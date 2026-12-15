import asyncio
from dataclasses import dataclass
import json
import logging
import time

import httpx
from pydantic import ValidationError

from backend.config import settings

logger = logging.getLogger(__name__)
API_URL = "https://api.groq.com/openai/v1"


class AIProviderError(Exception):
    def __init__(self, kind, message, retryable=False):
        super().__init__(message)
        self.kind = kind
        self.message = message
        self.retryable = retryable

    def public(self):
        return {"code": self.kind, "message": self.message, "retryable": self.retryable}


@dataclass
class Completion:
    text: str
    model: str


def classify_error(status_code):
    if status_code in (401, 403):
        return AIProviderError("authentication", "The assistant cannot connect. Please contact the platform administrator.")
    if status_code == 404:
        return AIProviderError("model_unavailable", "The configured AI model is unavailable. Please contact the platform administrator.", True)
    if status_code == 429:
        return AIProviderError("rate_limit", "AI is resting right now (rate limit reached). Please wait a moment and try again.", True)
    if status_code >= 500:
        return AIProviderError("service", "AI is resting temporarily. Please try again shortly.", True)
    return AIProviderError("invalid_request", "The assistant could not process this request. Try a shorter question.")


def malformed_error():
    return AIProviderError("invalid_response", "The assistant returned an incomplete response. Please retry.", True)


class GroqProvider:
    """OpenAI-compatible provider router with Groq primary/fallback and optional free-tier provider failover."""

    def __init__(self, transport=None, sleep=asyncio.sleep):
        self.transport = transport
        self.sleep = sleep

    def _client(self):
        return httpx.AsyncClient(transport=self.transport, timeout=httpx.Timeout(settings.GROQ_TIMEOUT_SECONDS, connect=8.0))

    def _models(self, model=None):
        initial = model or settings.GROQ_PRIMARY_MODEL
        alternate = settings.GROQ_PRIMARY_MODEL if initial == settings.GROQ_FALLBACK_MODEL else settings.GROQ_FALLBACK_MODEL
        return list(dict.fromkeys([initial, alternate]))

    def _headers(self):
        if not settings.GROQ_API_KEY:
            raise AIProviderError("not_configured", "AI is unavailable until an API key is configured.")
        return {"Authorization": f"Bearer {settings.GROQ_API_KEY}"}

    def _targets(self, model=None):
        """Return ordered (provider_name, base_url, headers, model_name) candidates."""
        targets = []
        if getattr(settings, "GROQ_API_KEY", ""):
            headers = {"Authorization": f"Bearer {settings.GROQ_API_KEY}"}
            for candidate in self._models(model):
                targets.append(("groq", API_URL, headers, candidate))

        optional_providers = (
            ("openrouter", "https://openrouter.ai/api/v1", getattr(settings, "OPENROUTER_API_KEY", ""), getattr(settings, "OPENROUTER_MODEL", "meta-llama/llama-3.3-70b-instruct:free")),
            ("cerebras", "https://api.cerebras.ai/v1", getattr(settings, "CEREBRAS_API_KEY", ""), getattr(settings, "CEREBRAS_MODEL", "llama-3.3-70b")),
            ("mistral", "https://api.mistral.ai/v1", getattr(settings, "MISTRAL_API_KEY", ""), getattr(settings, "MISTRAL_MODEL", "mistral-small-latest")),
            ("gemini", "https://generativelanguage.googleapis.com/v1beta/openai", getattr(settings, "GEMINI_API_KEY", ""), getattr(settings, "GEMINI_MODEL", "gemini-2.0-flash")),
        )
        for name, base_url, api_key, fallback_model in optional_providers:
            if api_key:
                targets.append((name, base_url, {"Authorization": f"Bearer {api_key}"}, fallback_model))

        if not targets:
            raise AIProviderError("not_configured", "AI is unavailable until an API key is configured.")
        return targets

    def _body(self, messages, model, stream=False, structured=False):
        body = {"model": model, "messages": messages, "temperature": 0.4, "stream": stream, "max_completion_tokens": settings.GROQ_MAX_TOKENS}
        if model.startswith("openai/gpt-oss-"):
            body.update({"reasoning_effort": "low", "include_reasoning": False})
        if structured:
            body["response_format"] = {"type": "json_object"}
        return body

    def _record(self, model, started, error=None, provider_name="groq"):
        logger.info("ai_request %s", json.dumps({"provider": provider_name, "model": model, "latency_ms": round((time.monotonic() - started) * 1000), "error_kind": error.kind if error else None}))

    async def _request(self, messages, model, structured=False, *, base_url=API_URL, headers=None, provider_name="groq"):
        req_headers = headers if headers is not None else self._headers()
        for attempt in range(settings.GROQ_MAX_RETRIES + 1):
            started = time.monotonic()
            error = None
            try:
                async with self._client() as client:
                    response = await client.post(f"{base_url}/chat/completions", headers=req_headers, json=self._body(messages, model, structured=structured))
                if response.status_code != 200:
                    raise classify_error(response.status_code)
                try:
                    payload = response.json()
                    content = payload["choices"][0]["message"]["content"]
                    if not isinstance(content, str) or not content.strip():
                        raise ValueError
                    if payload["choices"][0].get("finish_reason") == "length":
                        raise ValueError
                except (ValueError, KeyError, IndexError, TypeError):
                    raise malformed_error() from None
                self._record(model, started, provider_name=provider_name)
                return Completion(content, model)
            except httpx.TimeoutException:
                error = AIProviderError("timeout", "AI is taking a breather (request timed out). Please try again shortly.", True)
            except httpx.RequestError:
                error = AIProviderError("network", "The assistant connection was interrupted. Please retry.", True)
            except AIProviderError as failure:
                error = failure
            self._record(model, started, error, provider_name=provider_name)
            if error.kind not in {"rate_limit", "service", "timeout", "network"} or attempt == settings.GROQ_MAX_RETRIES:
                raise error
            await self.sleep(min(0.5 * 2 ** attempt, 2.0))

    @staticmethod
    def _should_try_fallback(error, provider_name, remaining_targets, failed_auth_providers):
        """Fallback across providers on auth failure, or across candidates on retryable errors."""
        if error.kind == "authentication":
            failed_auth_providers.add(provider_name)
            return any(target[0] not in failed_auth_providers for target in remaining_targets)
        return error.retryable

    async def complete(self, messages, model=None, structured=False):
        targets = self._targets(model)
        last_error = None
        failed_auth_providers = set()
        for idx, (provider_name, base_url, headers, candidate) in enumerate(targets):
            if provider_name in failed_auth_providers:
                continue
            try:
                return await self._request(messages, candidate, structured, base_url=base_url, headers=headers, provider_name=provider_name)
            except AIProviderError as error:
                if not self._should_try_fallback(error, provider_name, targets[idx + 1 :], failed_auth_providers):
                    raise
                last_error = error
        raise last_error

    async def structured(self, messages, schema, model=None):
        targets = self._targets(model)
        last_error = None
        failed_auth_providers = set()
        for idx, (provider_name, base_url, headers, candidate) in enumerate(targets):
            if provider_name in failed_auth_providers:
                continue
            try:
                completion = await self._request(messages, candidate, True, base_url=base_url, headers=headers, provider_name=provider_name)
                value = schema.model_validate_json(completion.text)
                return value, completion.model
            except ValidationError:
                last_error = malformed_error()
            except AIProviderError as error:
                if not self._should_try_fallback(error, provider_name, targets[idx + 1 :], failed_auth_providers):
                    raise
                last_error = error
        raise last_error

    async def stream(self, messages, model=None):
        targets = self._targets(model)
        last_error = None
        for provider_name, base_url, headers, candidate in targets:
            for attempt in range(settings.GROQ_MAX_RETRIES + 1):
                started = time.monotonic()
                emitted = False
                error = None
                try:
                    async with self._client() as client:
                        async with client.stream("POST", f"{base_url}/chat/completions", headers=headers, json=self._body(messages, candidate, stream=True)) as response:
                            if response.status_code != 200:
                                await response.aread()
                                raise classify_error(response.status_code)
                            async for line in response.aiter_lines():
                                if not line.startswith("data:"):
                                    continue
                                data = line[5:].strip()
                                if data == "[DONE]":
                                    if not emitted:
                                        raise malformed_error()
                                    self._record(candidate, started, provider_name=provider_name)
                                    return
                                try:
                                    event = json.loads(data)
                                    choices = event.get("choices", [])
                                    if not choices:
                                        continue
                                    if choices[0].get("finish_reason") == "length":
                                        raise malformed_error()
                                    content = choices[0].get("delta", {}).get("content", "")
                                    if not isinstance(content, str):
                                        raise ValueError
                                except (ValueError, TypeError, AttributeError, IndexError):
                                    raise malformed_error() from None
                                if content:
                                    emitted = True
                                    yield content
                            raise malformed_error()
                except httpx.TimeoutException:
                    error = AIProviderError("timeout", "AI is taking a breather (request timed out). Please try again shortly.", True)
                except httpx.RequestError:
                    error = AIProviderError("network", "The assistant connection was interrupted. Please retry.", True)
                except AIProviderError as failure:
                    error = failure
                self._record(candidate, started, error, provider_name=provider_name)
                if emitted or not error.retryable:
                    raise error
                last_error = error
                if error.kind not in {"rate_limit", "service", "timeout", "network"} or attempt == settings.GROQ_MAX_RETRIES:
                    break
                await self.sleep(min(0.5 * 2 ** attempt, 2.0))
        raise last_error

    async def available_models(self):
        async with self._client() as client:
            response = await client.get(f"{API_URL}/models", headers=self._headers())
        if response.status_code != 200:
            raise classify_error(response.status_code)
        return {item["id"] for item in response.json()["data"]}


provider = GroqProvider()
