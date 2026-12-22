import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

describe('P1-01 Monorepo Scaffold', () => {
  it('AC-1: builds all 3 apps and 2 libs with NestJS 12 and hexagonal folders', () => {
    const expectedOutputs = [
      'libs/contracts/dist/index.js',
      'libs/common/dist/index.js',
      'apps/identity-service/dist/main.js',
      'apps/import-service/dist/main.js',
      'apps/processing-service/dist/main.js',
    ];

    for (const relPath of expectedOutputs) {
      expect(existsSync(path.join(REPO_ROOT, relPath))).toBe(true);
    }

    const nestPkg = JSON.parse(
      readFileSync(path.join(REPO_ROOT, 'node_modules/@nestjs/core/package.json'), 'utf8'),
    ) as { version: string };
    expect(Number(nestPkg.version.split('.')[0])).toBeGreaterThanOrEqual(12);

    const apps = ['identity-service', 'import-service', 'processing-service'];
    const layers = ['domain', 'application', 'infrastructure', 'interface'];
    for (const app of apps) {
      for (const layer of layers) {
        expect(existsSync(path.join(REPO_ROOT, 'apps', app, 'src', layer))).toBe(true);
      }
    }
  });

  it('AC-3: enables TypeScript strict mode in tsconfig.base.json and every workspace tsconfig', () => {
    const baseConfig = JSON.parse(
      readFileSync(path.join(REPO_ROOT, 'tsconfig.base.json'), 'utf8'),
    ) as { compilerOptions: { strict?: boolean; noUncheckedIndexedAccess?: boolean } };
    expect(baseConfig.compilerOptions.strict).toBe(true);
    expect(baseConfig.compilerOptions.noUncheckedIndexedAccess).toBe(true);

    const workspaceTsconfigs = [
      'libs/contracts/tsconfig.json',
      'libs/common/tsconfig.json',
      'apps/identity-service/tsconfig.json',
      'apps/import-service/tsconfig.json',
      'apps/processing-service/tsconfig.json',
      'scripts/tsconfig.json',
    ];

    const tscBin = path.join(REPO_ROOT, 'node_modules/.bin/tsc');
    for (const relConfig of workspaceTsconfigs) {
      const resolvedRaw = execFileSync(
        tscBin,
        ['-p', path.join(REPO_ROOT, relConfig), '--showConfig'],
        {
          cwd: REPO_ROOT,
          encoding: 'utf8',
        },
      );
      const resolved = JSON.parse(resolvedRaw) as { compilerOptions: { strict?: boolean } };
      expect(resolved.compilerOptions.strict).toBe(true);
    }
  });

  it('AC-4: ignores secrets, terraform state, and tfvars while keeping example files tracked', () => {
    const mustIgnore = [
      '.env',
      '.env.local',
      'infra/terraform/envs/local/terraform.tfvars',
      'infra/terraform/envs/local/dev.auto.tfvars',
      'infra/terraform/envs/local/terraform.tfstate',
      'infra/terraform/.terraform/providers.json',
    ];

    for (const target of mustIgnore) {
      const ignored = execFileSync('git', ['check-ignore', target], {
        cwd: REPO_ROOT,
        encoding: 'utf8',
      }).trim();
      expect(ignored).toBe(target);
    }

    const mustNotIgnore = ['.env.example', 'infra/terraform/envs/local/terraform.tfvars.example'];
    for (const target of mustNotIgnore) {
      let exitCode = 0;
      try {
        execFileSync('git', ['check-ignore', target], { cwd: REPO_ROOT, stdio: 'pipe' });
      } catch (error) {
        exitCode = (error as { status?: number }).status ?? 1;
      }
      expect(exitCode).toBe(1);
    }
  });
});
