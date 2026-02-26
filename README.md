# Meeting Sentiment Analysis Repository

Monorepo for a meeting-analysis automation solution with two focused apps:

- `demo-app`: local/demo web app for direct audio upload and analysis
- `lambda-meeting-service`: deployment service for SharePoint -> S3 -> audio extraction -> Gemini analysis

---

## Project Metadata (fill these values)

| Item | Value |
|---|---|
| Repository URL | `<REPOSITORY_URL>` |
| Main Branch | `<MAIN_BRANCH>` |
| Project Owner | `<OWNER_OR_TEAM>` |
| Support Contact | `<EMAIL_OR_CHANNEL>` |

## Deployment Metadata (fill these values)

| Component | Environment | URL / ARN / Identifier |
|---|---|---|
| Demo App (`demo-app`) | `<dev/stage/prod>` | `<DEMO_APP_URL>` |
| Lambda API (`lambda-meeting-service`) | `<dev/stage/prod>` | `<API_GATEWAY_BASE_URL>` |
| Lambda Function | `<dev/stage/prod>` | `<LAMBDA_FUNCTION_ARN_OR_NAME>` |
| AWS Region | `<dev/stage/prod>` | `<AWS_REGION>` |
| S3 Bucket | `<dev/stage/prod>` | `<S3_BUCKET_NAME>` |

---

## What this repository does

This project automates meeting sentiment analysis from source recording to structured insights:

1. Retrieves meeting files from SharePoint
2. Uploads recordings/audio to public S3
3. Extracts audio from video recordings
4. Sends audio to Gemini for analysis
5. Returns structured JSON for downstream automation/reporting

Outputs include:
- per-speaker sentiment and emotion profile,
- tone shifts and sarcasm markers,
- overall summary and sentiment,
- quality warnings and confidence indicators.

---

## Repository Structure

```
.
├── demo-app/
│   ├── public/
│   ├── server.js
│   ├── package.json
│   └── README.md
└── lambda-meeting-service/
    ├── src/
    ├── Dockerfile
    ├── package.json
    └── README.md
```

---

## Quick Start

### 1) Demo App

```bash
cd demo-app
cp .env.example .env
npm install
npm run dev
```

Open `http://localhost:3000`.

### 2) Lambda Meeting Service

```bash
cd lambda-meeting-service
cp .env.example .env
npm install
npm start
```

Runs on `http://localhost:4000` by default.

---

## App Responsibilities

### `demo-app` (capability demo)
- Single-node local app for testing audio analysis behavior quickly
- Direct file upload to Gemini Files API
- Human-friendly UI for inspecting structured response and raw JSON

### `lambda-meeting-service` (deployment/automation service)
- API-first backend designed for Lambda + API Gateway or container hosting
- Integrates SharePoint (Microsoft Graph), S3, ffmpeg audio extraction, and Gemini
- Optimized for workflow orchestration (Power Automate or other event pipelines)

---

## Developer Notes

- Keep secrets in `.env`; never commit credentials.
- Use `demo-app` to tune prompts/output schema quickly.
- Use `lambda-meeting-service` for production automation and integration flows.
