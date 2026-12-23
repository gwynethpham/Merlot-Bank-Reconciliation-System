# Staging & Production Environment Architecture (AWS — T2/T3)

> Matches `docs/instruction.md` §10.5: staging and production share one Terraform stack (`modules/aws_stack`) differing only in variables (Single-AZ vs Multi-AZ RDS & Amazon MQ, single vs per-AZ NAT Gateway, autoscaling bounds, S3 versioning, and WAF). Includes T3 `aws_queue_metrics` Lambda, WAF, and CloudWatch alarms.

![Staging and Production AWS Architecture](./env-staging-production.png)

```mermaid
flowchart TB
    Clients["Bank Back-Office API Clients\n(HTTPS)"]
    CF["Amazon CloudFront\nhttps://dxxxx.cloudfront.net (AWS cert)\nor optional custom domain, no caching"]
    WAF["AWS WAF (CLOUDFRONT scope, us-east-1) [T3, Prod enabled]\nRate & Managed Rules"]
    ECR["Amazon ECR\nContainer Images"]
    Secrets["AWS Secrets Manager\nRDS Master, MQ Pass,\nJWT Private Key, Internal Token"]
    S3Imports["Amazon S3 (Imports Bucket)\nSSE-KMS, Public Access Blocked,\nVersioning (Prod), 7d Abort Multipart"]
    SNS["Amazon SNS\nOperations Alerts"]

    subgraph VPC["AWS VPC (ap-southeast-1, Multi-AZ)"]
        subgraph PublicSubnets["Public Subnets (AZ-a / AZ-b)"]
            NAT["NAT Gateway\n(Staging: single | Prod: per-AZ)"]
        end

        subgraph AppSubnets["Private App Subnets (ECS Fargate)"]
            ALB["Internal Application Load Balancer\nHTTP :80 from CloudFront VPC origin only"]
            IdECS["ECS Service: identity-service\n(:3001)"]
            ImECS["ECS Service: import-service\n(:3002, IAM: s3:PutObject/GetObject)"]
            PrECS["ECS Service: processing-service\n(:3003 internal via ECS Service Connect,\nstopTimeout=120s, Prod 2-10 tasks)"]
            MigTask["One-Shot ECS RunTask\nmigrate (runs before rollout)"]
            QueueLambda["Lambda: aws_queue_metrics [T3]\nPolls RabbitMQ Mgmt API every 1m"]
        end

        subgraph DataSubnets["Private Data Subnets (No Public Access)"]
            RDS[("Amazon RDS PostgreSQL 18\nEncrypted, Managed Master Secret\nStaging: db.t4g.medium Single-AZ\nProd: db.m7g.large Multi-AZ, 35d backup")]
            MQ["Amazon MQ for RabbitMQ 4.2\nAMQPS (:5671)\nStaging: mq.m7g.medium Single\nProd: mq.m7g.large Cluster Multi-AZ"]
        end

        S3Endpoint["S3 Gateway VPC Endpoint\n(Zero NAT egress fees for large files)"]
    end

    subgraph Obs["Observability & Autoscaling [T3]"]
        EB["EventBridge Scheduler (1m)"]
        CW["CloudWatch Metrics & Alarms\nQueueReady, DlqReady > 0,\nALB 5xx, RDS CPU/Storage, MQ Mem"]
    end

    Clients --> CF
    WAF -.->|"web_acl_id"| CF
    CF -->|"VPC origin (private AWS network)"| ALB
    ALB -->|"/oauth/*"| IdECS
    ALB -->|"/v1/*"| ImECS
    ImECS -->|"Internal HTTP (Service Connect)\nX-Internal-Token"| PrECS

    IdECS -->|"TLS 5432"| RDS
    ImECS -->|"TLS 5432"| RDS
    PrECS -->|"TLS 5432"| RDS
    MigTask -->|"TLS 5432"| RDS

    ImECS -->|"AMQPS 5671"| MQ
    PrECS -->|"AMQPS 5671"| MQ

    ImECS --> S3Endpoint --> S3Imports
    PrECS --> S3Endpoint --> S3Imports

    AppSubnets -.->|"Pull images"| ECR
    AppSubnets -.->|"Read own secrets"| Secrets

    EB -->|"Trigger"| QueueLambda
    QueueLambda -->|"HTTPS Mgmt API"| MQ
    QueueLambda -->|"Publish QueueReady / DlqReady"| CW
    CW -->|"Scale out/in"| PrECS
    CW -->|"Alarm notifications"| SNS
```
