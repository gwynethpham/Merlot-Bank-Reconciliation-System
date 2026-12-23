# --- CloudFront public edge + VPC origin (staging / production) --------------
# Public clients call https://<distribution>.cloudfront.net (or an optional custom domain).
# CloudFront terminates TLS with its own certificate and forwards to the internal ALB through
# a VPC origin, so no Route 53 zone, ACM certificate, or external DNS CNAME is required.

locals {
  custom_domain_enabled = length(trimspace(var.custom_domain)) > 0
  alb_origin_id         = "${var.env_name}-bankrec-internal-alb"
}

# API traffic must never be cached and must reach the origin with every viewer header
# (Authorization bearer/basic credentials, Content-Type, Idempotency-Key, ...), cookie and query string.
data "aws_cloudfront_cache_policy" "caching_disabled" {
  name = "Managed-CachingDisabled"
}

data "aws_cloudfront_origin_request_policy" "all_viewer" {
  name = "Managed-AllViewer"
}

resource "aws_cloudfront_vpc_origin" "alb" {
  vpc_origin_endpoint_config {
    name                   = local.alb_origin_id
    arn                    = aws_lb.origin.arn
    http_port              = 80
    https_port             = 443
    origin_protocol_policy = "http-only"

    origin_ssl_protocols {
      items    = ["TLSv1.2"]
      quantity = 1
    }
  }
}

# trivy:ignore:AVD-AWS-0010 Edge access is audited through WAF logs (production) and ALB/ECS logs; standard CloudFront access logging can be enabled once a log bucket is provisioned.
# trivy:ignore:AVD-AWS-0011 WAF is attached via web_acl_id when enable_waf is true (production); staging intentionally runs without WAF per §10.5.
# trivy:ignore:AVD-AWS-0013 The *.cloudfront.net default certificate does not allow choosing a minimum TLS version; TLSv1.2_2021 is enforced whenever custom_domain is configured.
resource "aws_cloudfront_distribution" "api" {
  enabled         = true
  comment         = "${var.env_name} BankRec public API edge (/oauth/*, /.well-known/*, /v1/*)"
  is_ipv6_enabled = true
  http_version    = "http2and3"
  price_class     = var.cloudfront_price_class
  aliases         = local.custom_domain_enabled ? [var.custom_domain] : []
  web_acl_id      = var.enable_waf ? aws_wafv2_web_acl.public[0].arn : null

  origin {
    origin_id   = local.alb_origin_id
    domain_name = aws_lb.origin.dns_name

    vpc_origin_config {
      vpc_origin_id            = aws_cloudfront_vpc_origin.alb.id
      origin_read_timeout      = var.cloudfront_origin_read_timeout
      origin_keepalive_timeout = 60
    }
  }

  default_cache_behavior {
    target_origin_id         = local.alb_origin_id
    viewer_protocol_policy   = "https-only"
    allowed_methods          = ["DELETE", "GET", "HEAD", "OPTIONS", "PATCH", "POST", "PUT"]
    cached_methods           = ["GET", "HEAD"]
    cache_policy_id          = data.aws_cloudfront_cache_policy.caching_disabled.id
    origin_request_policy_id = data.aws_cloudfront_origin_request_policy.all_viewer.id
    compress                 = true
  }

  restrictions {
    geo_restriction {
      restriction_type = "none"
    }
  }

  viewer_certificate {
    cloudfront_default_certificate = !local.custom_domain_enabled
    acm_certificate_arn            = local.custom_domain_enabled ? var.custom_domain_certificate_arn : null
    ssl_support_method             = local.custom_domain_enabled ? "sni-only" : null
    minimum_protocol_version       = local.custom_domain_enabled ? "TLSv1.2_2021" : "TLSv1"
  }

  lifecycle {
    precondition {
      condition     = !local.custom_domain_enabled || startswith(var.custom_domain_certificate_arn, "arn:aws:acm:us-east-1:")
      error_message = "custom_domain requires custom_domain_certificate_arn to be an ACM certificate ARN in us-east-1 (CloudFront requirement)."
    }
  }
}
