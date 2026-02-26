# Demo App

This app is a local demo for meeting/audio sentiment analysis using Gemini.

It accepts an uploaded audio file and returns structured JSON with:
- speaker diarization (best effort),
- per-speaker sentiment and emotions,
- tone changes and sarcasm flags,
- overall summary and sentiment.

## Run locally

1. Create environment file:
   - Copy `.env.example` to `.env`
2. Install dependencies:
   - `npm install`
3. Start:
   - `npm run dev`
4. Open:
   - `http://localhost:3000`

## Notes

- This is for capability demo and prompt/output prototyping.
- For automated SharePoint -> S3 -> Gemini pipelines, use `../lambda-meeting-service`.
