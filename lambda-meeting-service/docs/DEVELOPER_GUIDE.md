# Lambda Meeting Service - Developer Guide

## Purpose

`lambda-meeting-service` is the production-oriented backend for meeting sentiment automation.
It bridges storage systems (SharePoint and S3), media processing (`ffmpeg`), and LLM inference (Gemini).

This service exists so workflow tools can call stable HTTP endpoints instead of manually handling file transfer, conversion, and model API logic.

## Core Capabilities

1. Retrieve meeting files from SharePoint using Microsoft Graph credentials.
2. Push recordings and derived audio files to S3 with predictable key naming.
3. Extract audio from video with configurable output format.
4. Run Gemini analysis on audio URL input and return JSON output.
5. Retry transient network/storage/model operations with exponential backoff.

## Source Layout

- `src/index.js`: main Express app with endpoint implementations and helper functions.
- `src/lambda.js`: Lambda adapter using `@vendia/serverless-express`.
- `Dockerfile`: container runtime packaging.
- `lambda-policy.json` and `trust-policy.json`: IAM bootstrap templates.

## Request Flows

### A) SharePoint -> S3 flow (`POST /sharepoint/meetings`)

1. Validate request shape (`shareUrl`, `itemId`, or `filePath` variants).
2. Acquire Graph token via client credentials.
3. Resolve file download URL from share link, path, or item ID.
4. Stream data directly from SharePoint response body to multipart S3 upload.
5. Return generated S3 key and public URL.

### B) Video -> Audio flow (`POST /meetings/extract-audio`)

1. Download video URL to temp file.
2. Run `ffmpeg` with selected codec settings.
3. Upload audio output file to S3.
4. Clean up temporary files.
5. Return S3 key and public URL.

### C) Audio -> Gemini flow (`POST /analysis/gemini`)

1. Download audio URL into memory buffer.
2. Upload audio to Gemini Files API (resumable upload protocol).
3. Call `generateContent` with prompt and `file_data`.
4. Parse candidate text into JSON (with markdown fence cleanup fallback).
5. Return parsed JSON or warning+raw text.

## Reliability and Error Behavior

- `withRetry()` wraps download/upload calls and retries with exponential delay.
- Endpoint responses normalize errors into `{ error, detail }`.
- Safe cleanup helpers prevent throw-on-cleanup failures for temp files.
- JSON parse fallback avoids hard failure when model returns non-JSON text.

## Security Considerations

- API key middleware protects all endpoints except `/health`.
- Secrets are loaded from environment variables.
- SharePoint access uses app credentials (client credentials flow).
- S3 object exposure depends on bucket policy, ACL usage, and URL strategy.

## Operational Dependencies

- `ffmpeg` must be installed in runtime image/host.
- Network egress must allow:
  - Microsoft Graph APIs
  - Google Generative Language APIs
  - S3 endpoints
- IAM credentials must allow the required S3 object write operations.

## Integration Notes for Automation Teams

- Prefer stable IDs (`driveId + itemId`) over dynamic path strings.
- Store endpoint outputs (`publicUrl`, analysis JSON) as workflow variables.
- Capture and monitor `detail` error messages for support triage.
- Start with lower-volume schedule runs, then scale concurrency gradually.

## Recommended Next Improvements

1. Add structured request/response logging with correlation IDs.
2. Add OpenAPI spec for endpoint contracts.
3. Add integration tests with mocked Graph/S3/Gemini boundaries.
4. Add optional webhook/callback mode for long-running processing.
