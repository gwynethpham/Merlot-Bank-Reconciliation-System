module "network" {
  source = "../aws_network"

  env_name         = var.env_name
  region           = var.region
  vpc_cidr         = var.vpc_cidr
  azs              = var.azs
  nat_gateway_mode = var.nat_gateway_mode
}

module "data" {
  source = "../aws_data"

  env_name             = var.env_name
  region               = var.region
  data_subnet_ids      = module.network.data_subnet_ids
  db_security_group_id = module.network.security_group_ids.db
  mq_security_group_id = module.network.security_group_ids.mq
  db_instance_class    = var.db_instance_class
  db_multi_az          = var.db_multi_az
  db_storage_gb        = var.db_storage_gb
  db_max_storage_gb    = var.db_max_storage_gb
  db_backup_days       = var.db_backup_days
  deletion_protection  = var.deletion_protection
  mq_deployment_mode   = var.mq_deployment_mode
  mq_instance_type     = var.mq_instance_type
  s3_versioning        = var.s3_versioning
}

module "app" {
  source = "../aws_app"

  providers = {
    aws           = aws
    aws.us_east_1 = aws.us_east_1
  }

  env_name                       = var.env_name
  region                         = var.region
  image_tag                      = var.image_tag
  vpc_id                         = module.network.vpc_id
  app_subnet_ids                 = module.network.app_subnet_ids
  alb_security_group_id          = module.network.security_group_ids.alb
  identity_security_group_id     = module.network.security_group_ids.identity
  import_security_group_id       = module.network.security_group_ids.import
  processing_security_group_id   = module.network.security_group_ids.processing
  custom_domain                  = var.custom_domain
  custom_domain_certificate_arn  = var.custom_domain_certificate_arn
  cloudfront_origin_read_timeout = var.cloudfront_origin_read_timeout
  alb_idle_timeout               = var.alb_idle_timeout
  db_address                     = module.data.db_address
  db_port                        = module.data.db_port
  db_master_user_secret_arn      = module.data.db_master_user_secret_arn
  db_role_secret_arns            = module.data.db_role_secret_arns
  mq_secret_arn                  = module.data.mq_secret_arn
  jwt_secret_arn                 = module.data.jwt_secret_arn
  internal_token_secret_arn      = module.data.internal_token_secret_arn
  imports_bucket_name            = module.data.imports_bucket_name
  imports_bucket_arn             = module.data.imports_bucket_arn
  kms_key_arn                    = module.data.kms_key_arn
  processing_min                 = var.processing_min
  processing_max                 = var.processing_max
  enable_waf                     = var.enable_waf
  service_connect_tls_pca_arn    = var.service_connect_tls_pca_arn
  service_connect_tls_role_arn   = var.service_connect_tls_role_arn
}

module "queue_metrics" {
  source = "../aws_queue_metrics"

  env_name                      = var.env_name
  vpc_id                        = module.network.vpc_id
  app_subnet_ids                = module.network.app_subnet_ids
  mq_security_group_id          = module.network.security_group_ids.mq
  mq_console_url                = module.data.mq_console_url
  mq_broker_name                = module.data.mq_broker_name
  mq_secret_arn                 = module.data.mq_secret_arn
  kms_key_arn                   = module.data.kms_key_arn
  alb_arn_suffix                = module.app.alb_arn_suffix
  ecs_cluster_name              = module.app.ecs_cluster_name
  ecs_service_names             = module.app.service_names
  processing_autoscaling_target = module.app.processing_autoscaling_target
  db_identifier                 = module.data.db_identifier
}
