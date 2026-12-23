output "lambda_function_name" {
  description = "Name of the queue-metrics polling Lambda function."
  value       = aws_lambda_function.queue_metrics.function_name
}

output "lambda_function_arn" {
  description = "ARN of the queue-metrics polling Lambda function."
  value       = aws_lambda_function.queue_metrics.arn
}

output "scheduler_arn" {
  description = "ARN of the EventBridge Scheduler triggering the queue-metrics Lambda every minute."
  value       = aws_scheduler_schedule.queue_metrics.arn
}

output "sns_alerts_topic_arn" {
  description = "ARN of the KMS-encrypted SNS topic receiving CloudWatch alarm notifications."
  value       = aws_sns_topic.alerts.arn
}

output "alarm_names" {
  description = "Map of CloudWatch alarm names managed by aws_queue_metrics."
  value = {
    dlq_depth         = aws_cloudwatch_metric_alarm.dlq_depth.alarm_name
    alb_5xx           = aws_cloudwatch_metric_alarm.alb_5xx.alarm_name
    ecs_task_restarts = { for k, v in aws_cloudwatch_metric_alarm.ecs_task_restarts : k => v.alarm_name }
    rds_cpu           = aws_cloudwatch_metric_alarm.rds_cpu.alarm_name
    rds_free_storage  = aws_cloudwatch_metric_alarm.rds_free_storage.alarm_name
    mq_memory         = aws_cloudwatch_metric_alarm.mq_memory.alarm_name
  }
}
