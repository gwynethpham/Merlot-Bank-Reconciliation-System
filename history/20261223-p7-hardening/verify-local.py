"""Run Phase 7 host/Compose smoke checks on generated fixtures and a private stack."""
import contextlib
import json
import os
from pathlib import Path
import signal
import socket
import subprocess
import sys
import tempfile
import time
import urllib.request

repo = Path(__file__).resolve().parents[2]
mode = sys.argv[1]
if mode not in {"host", "compose", "integration"}:
    raise SystemExit("Expected host, compose or integration")
sample = json.loads(subprocess.check_output([
    "node", "-e", "console.log(JSON.stringify(require('util').parseEnv(require('fs').readFileSync('.env.example','utf8'))))",
], cwd=repo, text=True))
service_ports = ("POSTGRES_PORT", "RABBITMQ_PORT", "RABBITMQ_MGMT_PORT", "S3_PORT",
                 "IDENTITY_SERVICE_PORT", "IMPORT_SERVICE_PORT", "PROCESSING_SERVICE_PORT")

with contextlib.ExitStack() as stack:
    sockets = [stack.enter_context(socket.socket()) for _ in range(len(service_ports) + 1)]
    for s in sockets:
        s.bind(("127.0.0.1", 0))
    ports = [str(s.getsockname()[1]) for s in sockets]
    for key, value in zip(service_ports, ports):
        sample[key] = value

identity_port = ports[-1] if mode == "host" else sample["IDENTITY_SERVICE_PORT"]
sample["RABBITMQ_URL"] = "amqp://{}:{}@127.0.0.1:{}".format(
    sample["RABBITMQ_USER"], sample["RABBITMQ_PASSWORD"], sample["RABBITMQ_PORT"])
sample["S3_ENDPOINT"] = "http://127.0.0.1:" + sample["S3_PORT"]
sample["JWKS_URI"] = f"http://127.0.0.1:{identity_port}/.well-known/jwks.json"
sample["PROCESSING_SERVICE_URL"] = "http://127.0.0.1:" + sample["PROCESSING_SERVICE_PORT"]
fixtures = "".join(f"{key}={json.dumps(value)}\n" for key, value in sample.items())
services = ("postgres", "rabbitmq", "seaweedfs", "migrate", "identity-service",
            "processing-service", "import-service")
demo_env = {
    "IDENTITY_URL": "http://127.0.0.1:" + identity_port,
    "IMPORT_URL": "http://127.0.0.1:" + sample["IMPORT_SERVICE_PORT"],
}
local_env = {key: os.environ[key] for key in ("PATH", "HOME", "USER", "TMPDIR") if key in os.environ}

def run(command, env=None):
    print("$ " + " ".join(map(str, command)), flush=True)
    subprocess.run(command, cwd=repo, env=env, check=True)

def wait_for_ready(url, process):
    deadline = time.monotonic() + 45
    while time.monotonic() < deadline:
        if process.poll() is not None:
            raise RuntimeError(f"Host watch exited with {process.returncode}")
        try:
            with urllib.request.urlopen(url + "/health/ready", timeout=2) as response:
                if response.status == 200:
                    print("Ready", url, flush=True)
                    return
        except OSError:
            time.sleep(0.3)
    raise RuntimeError(f"Readiness timeout for {url}")

with tempfile.TemporaryDirectory(prefix="bankrec-p7-verify-") as tmp:
    temp = Path(tmp)
    override = temp / "override.yml"
    override.write_text("services:\n" + "".join(
        f"  {service}:\n    container_name: !reset null\n" for service in services))
    env_file = temp / "fixture.env"
    env_file.write_text(fixtures)
    compose = ["docker", "compose", "-p", temp.name.lower().replace("_", "-"),
               "--env-file", env_file, "-f", repo / "docker-compose.yml", "-f", override]
    try:
        if mode == "compose":
            run([*compose, "up", "--build", "--wait", "--wait-timeout", "150"])
            run(["bash", "scripts/demo.sh"], {**local_env, **sample, **demo_env})
        else:
            run([*compose, "up", "-d", "--wait", "postgres", "rabbitmq", "seaweedfs"])
            if mode == "integration":
                run([*compose, "up", "-d", "--build", "migrate"])
                run([*compose, "wait", "migrate"])
                ci_env = {
                    **local_env, **sample, "COMPOSE_PROJECT_NAME": temp.name.lower().replace("_", "-"),
                    "COMPOSE_ENV_FILES": str(env_file),
                    "COMPOSE_FILE": f"{repo / 'docker-compose.yml'}:{override}",
                    "NODE_OPTIONS": "--experimental-vm-modules",
                }
                run(["pnpm", "jest", "--runInBand", "--testPathPatterns=tests/p[123]-.*\\.integration\\.spec\\.ts$"], ci_env)
            else:
                dotenv = repo / ".env"
                with dotenv.open("x") as f:
                    f.write(fixtures)
                try:
                    run(["pnpm", "migrate"], local_env)
                    run(["pnpm", "seed"], local_env)
                    host = subprocess.Popen(["pnpm", "start:dev"], cwd=repo,
                        env={**local_env, "IDENTITY_SERVICE_PORT": identity_port}, start_new_session=True)
                    try:
                        wait_for_ready(demo_env["IDENTITY_URL"], host)
                        wait_for_ready(demo_env["IMPORT_URL"], host)
                        wait_for_ready(sample["PROCESSING_SERVICE_URL"], host)
                        run(["bash", "scripts/demo.sh"], {**local_env, **demo_env})
                    finally:
                        if host.poll() is None:
                            os.killpg(host.pid, signal.SIGTERM)
                            try:
                                host.wait(timeout=12)
                            except subprocess.TimeoutExpired:
                                os.killpg(host.pid, signal.SIGKILL)
                                host.wait()
                finally:
                    dotenv.unlink()
    finally:
        run([*compose, "down", "--volumes"])
