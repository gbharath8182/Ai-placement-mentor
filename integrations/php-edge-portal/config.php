<?php
declare(strict_types=1);

/**
 * Configuration for the AI Placement Mentor PHP 8 Edge Portal.
 * Completely isolated from the Render Python 3.11.9 runtime.
 * Configure via environment variables on your Apache/cPanel/LAMP host.
 */
final class PortalConfig
{
    public readonly string $originUrl;
    public readonly string $cacheDir;
    public readonly int $freshTtlSeconds;
    public readonly int $staleTtlSeconds;
    public readonly int $timeoutSeconds;
    public readonly int $maxBytes;
    public readonly string $warmSecret;

    public function __construct()
    {
        $rawOrigin = rtrim((string) (getenv('APM_ORIGIN_URL') ?: 'https://ai-placement-mentor-zo2w.onrender.com'), '/');
        if (!self::isAllowedOrigin($rawOrigin)) {
            throw new InvalidArgumentException('APM_ORIGIN_URL must be an HTTPS URL (or http://localhost / http://127.0.0.1 for local testing).');
        }
        $this->originUrl = $rawOrigin;

        $defaultCache = dirname(__DIR__) . DIRECTORY_SEPARATOR . 'cache';
        $this->cacheDir = (string) (getenv('APM_CACHE_DIR') ?: $defaultCache);
        $this->freshTtlSeconds = max(30, (int) (getenv('APM_CACHE_TTL_SECONDS') ?: 300));
        $this->staleTtlSeconds = max($this->freshTtlSeconds, (int) (getenv('APM_STALE_TTL_SECONDS') ?: 86400));
        $this->timeoutSeconds = max(2, min(15, (int) (getenv('APM_ORIGIN_TIMEOUT_SECONDS') ?: 6)));
        $this->maxBytes = 2 * 1024 * 1024; // 2 MiB hard ceiling per cached payload
        $this->warmSecret = (string) (getenv('APM_WARM_HMAC_SECRET') ?: '');
    }

    private static function isAllowedOrigin(string $url): bool
    {
        $parts = parse_url($url);
        if (!is_array($parts) || empty($parts['scheme']) || empty($parts['host'])) {
            return false;
        }
        $scheme = strtolower((string) $parts['scheme']);
        $host = strtolower((string) $parts['host']);
        if ($scheme === 'https') {
            return true;
        }
        return $scheme === 'http' && in_array($host, ['localhost', '127.0.0.1'], true);
    }
}
