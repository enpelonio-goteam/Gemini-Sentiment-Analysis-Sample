# Lambda Meeting Service

API-first service for automated meeting processing and sentiment analysis.

This app is designed for deployment workflows (Lambda/API Gateway, containerized services, and automation orchestrators like Power Automate).

For deeper internals, see `docs/DEVELOPER_GUIDE.md`.

---

## Service Metadata (fill these values)

| Item | Value |
|---|---|
| Repository URL | `<REPOSITORY_URL>` |
| Service Path | `lambda-meeting-service` |
| Runtime | `Node.js` |
| Main Entry | `src/index.js` |
| Lambda Handler | `src/lambda.handler` |
| Service Owner | `<OWNER_OR_TEAM>` |

## Deployment Metadata (fill these values)

| Environment | API Base URL | Lambda Function | AWS Region | Notes |
|---|---|---|---|---|
| dev | `<DEV_API_URL>` | `<DEV_LAMBDA_NAME_OR_ARN>` | `<DEV_REGION>` | `<NOTES>` |
| stage | `<STAGE_API_URL>` | `<STAGE_LAMBDA_NAME_OR_ARN>` | `<STAGE_REGION>` | `<NOTES>` |
| prod | `<PROD_API_URL>` | `<PROD_LAMBDA_NAME_OR_ARN>` | `<PROD_REGION>` | `<NOTES>` |

---

## What this service does

This service automates three core actions:

1. **SharePoint to S3 transfer**  
   Downloads meeting recordings from SharePoint (Microsoft Graph) and uploads to S3.

2. **Audio extraction**  
   Downloads a video from URL, extracts audio with `ffmpeg`, uploads audio to S3.

3. **Gemini analysis**  
   Downloads audio by URL, uploads to Gemini Files API, and executes prompt-based analysis.

It returns JSON-ready outputs so downstream systems can consume results directly.

---

## High-Level Architecture

1. Client/automation flow calls HTTP endpoint.
2. API key middleware validates `x-api-key` (except `/health`).
3. Service executes specific pipeline:
   - SharePoint/Graph access token and download URL resolution
   - Streaming or file-based transfer to S3
   - Optional ffmpeg conversion
   - Gemini Files upload + `generateContent`
4. Response is normalized and returned as JSON (or warning + raw text fallback).

---

## API Endpoints

### `GET /health`

Basic health response.

### `GET /config`

Returns selected model and missing required environment variables.

### `POST /sharepoint/meetings`

Transfers a meeting file from SharePoint to S3.

Request body:

```json
{
  "shareUrl": "https://.../Shared%20Documents/Meeting%20Sentiment%20Analysis",
  "fileName": "my-meeting.mp4",
  "filePath": "Shared Documents/Meeting Sentiment Analysis/my-meeting.mp4",
  "siteId": "your-site-id",
  "driveId": "your-drive-id",
  "itemId": "your-item-id",
  "s3FileName": "optional-output-name.mp4"
}
```

Response:

```json
{
  "key": "meeting sentiment analysis/meetings/optional-output-name.mp4",
  "publicUrl": "https://..."
}
```

Notes:
- `shareUrl` file links can work without `fileName`.
- `shareUrl` folder links require `fileName`.
- `itemId + driveId` is recommended for stable automation.
- Path and link parsing utilities support multiple SharePoint input styles.

### `POST /meetings/extract-audio`

Extracts audio from video and uploads to S3.

Request body:

```json
{
  "videoUrl": "https://public-link/video.mp4",
  "outputName": "optional-name.wav"
}
```

Response:

```json
{
  "key": "meeting sentiment analysis/audios/optional-name.wav",
  "publicUrl": "https://..."
}
```

### `POST /analysis/gemini`

Runs Gemini analysis for an audio URL using caller-provided prompt.

Request body:

```json
{
  "audioUrl": "https://public-link/audio.wav",
  "prompt": "Analyze this meeting for sentiment and emotions.",
  "mimeType": "audio/wav"
}
```

Response:
- Parsed JSON response when valid
- `warning + rawText` fallback when model output is not valid JSON

---

## Environment Variables

Create `.env` from `.env.example` and fill values.

### AWS / S3
- `S3_BUCKET`
- `S3_REGION`
- `AWS_ACCESS_KEY_ID`
- `AWS_SECRET_ACCESS_KEY`
- `AWS_SESSION_TOKEN` (optional)
- `S3_PUBLIC_BASE_URL` (optional)
- `S3_ACL` (optional)

### SharePoint / Microsoft Graph
- `SP_TENANT_ID`
- `SP_CLIENT_ID`
- `SP_CLIENT_SECRET`
- `SP_HOSTNAME`
- `SP_SITE_PATH`
- `SP_SITE_ID` (optional, older path mode)
- `SP_DRIVE_ID` (optional)
- `SP_FOLDER_PATH` (optional)

### Gemini
- `GEMINI_API_KEY`
- `GEMINI_MODEL`

### Service controls
- `API_KEY` (optional endpoint protection key)
- `PORT` (default `4000`)
- `JSON_LIMIT` (default `10mb`)
- `AUDIO_FORMAT` (`wav | mp3 | m4a`)
- `RETRY_MAX`
- `RETRY_BASE_MS`

---

## How it is implemented

Key implementation modules in `src/index.js`:

- **Express API layer** for route handling and auth middleware.
- **SharePoint integration** via Graph token retrieval and share link resolution.
- **S3 upload strategies**:
  - direct `PutObject` for local files,
  - multipart streaming upload (`@aws-sdk/lib-storage`) for large SharePoint downloads.
- **Audio extraction** with child process `ffmpeg`.
- **Gemini integration**:
  - Files API resumable upload
  - `generateContent` calls with configurable model
  - JSON cleanup + parse fallback logic
- **Resilience utilities**:
  - exponential retry wrapper
  - temporary file cleanup
  - structured error payloads

Lambda entry is in `src/lambda.js`, using `@vendia/serverless-express`.

---

## Local Development

```bash
npm install
npm start
```

Default local URL: `http://localhost:4000`

## Docker

```bash
docker build -t meeting-lambda-service .
docker run --env-file .env -p 4000:4000 meeting-lambda-service
```

---

## Example Automation Sequence

1. Call `/sharepoint/meetings` to make recording publicly accessible in S3.
2. Call `/meetings/extract-audio` to generate analysis-ready audio.
3. Call `/analysis/gemini` with sentiment prompt and audio URL.
4. Store response JSON in reporting DB/dashboard/workflow output.

---

## Known Constraints

- Diarization and sarcasm detection are best-effort.
- Audio quality and speaker overlap affect confidence.
- `ffmpeg` must be available in runtime for extraction endpoint.
- Public URL strategy depends on S3 bucket/public access policy design.
