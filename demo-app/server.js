import "dotenv/config";
import express from "express";
import fs from "fs";
import { promises as fsp } from "fs";
import multer from "multer";
import path from "path";
import { fileURLToPath } from "url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const uploadDir = path.join(__dirname, "uploads");
fs.mkdirSync(uploadDir, { recursive: true });
const maxUploadMB = Number(process.env.MAX_UPLOAD_MB || 1024);
const upload = multer({
  dest: uploadDir,
  limits: { fileSize: maxUploadMB * 1024 * 1024 }
});

const MODEL =
  process.env.GEMINI_MODEL || "gemini-3-flash-preview";
const API_KEY = process.env.GEMINI_API_KEY;

app.use(express.static(path.join(__dirname, "public")));

app.use((err, req, res, next) => {
  if (err?.code === "LIMIT_FILE_SIZE") {
    return res.status(413).json({
      error: "Uploaded file is too large.",
      detail: `Max upload size is ${maxUploadMB} MB.`
    });
  }
  return next(err);
});

app.get("/config", (req, res) => {
  res.json({ model: MODEL });
});

app.post("/analyze", upload.single("audio"), async (req, res) => {
  try {
    if (!API_KEY) {
      return res.status(500).json({
        error: "Missing GEMINI_API_KEY in environment."
      });
    }

    if (!req.file) {
      return res.status(400).json({ error: "No audio file uploaded." });
    }

    const audioBuffer = await fsp.readFile(req.file.path);
    await fsp.unlink(req.file.path).catch(() => {});
    const languageHint = (req.body.language || "").trim();
    const speakerHint = (req.body.speakerHint || "").trim();
    const extraNotes = (req.body.extraNotes || "").trim();

    const systemInstruction = [
      "You are an expert speech and emotion analyst.",
      "Your job is to analyze a multi-speaker audio file.",
      "Return strict JSON only. No markdown or extra text.",
      "If diarization is uncertain, say so in warnings."
    ].join(" ");

    const userPrompt = [
      "Analyze the audio with diarization.",
      "Identify distinct speakers and segment by time ranges.",
      "For each segment, include transcript, sentiment, emotions, tone,",
      "and sarcasm detection with confidence and evidence.",
      "Also provide per-speaker overall sentiment and emotion profile,",
      "tone changes, and sarcasm flags.",
      "Provide an overall summary, overall sentiment,",
      "notable tone shifts, and audio quality assessment.",
      "Output schema:",
      "{",
      '  "speakers": [',
      "    {",
      '      "id": "Speaker 1",',
      '      "summary": "string",',
      '      "overall_sentiment": { "label": "positive|neutral|negative|mixed", "confidence": 0.0, "rationale": "string" },',
      '      "emotions": [ { "label": "string", "confidence": 0.0, "evidence": "string" } ],',
      '      "tone_profile": [ "string" ],',
      '      "segments": [',
      "        {",
      '          "start_sec": 0.0,',
      '          "end_sec": 0.0,',
      '          "transcript": "string",',
      '          "sentiment": { "label": "positive|neutral|negative|mixed", "confidence": 0.0, "rationale": "string" },',
      '          "emotions": [ { "label": "string", "confidence": 0.0, "evidence": "string" } ],',
      '          "tone": [ "string" ],',
      '          "sarcasm": { "is_sarcastic": false, "confidence": 0.0, "reason": "string" }',
      "        }",
      "      ],",
      '      "tone_changes": [',
      '        { "start_sec": 0.0, "end_sec": 0.0, "from_tone": "string", "to_tone": "string", "reason": "string" }',
      "      ],",
      '      "sarcasm_flags": [',
      '        { "start_sec": 0.0, "end_sec": 0.0, "text": "string", "confidence": 0.0, "reason": "string" }',
      "      ]",
      "    }",
      "  ],",
      '  "overall": {',
      '    "summary": "string",',
      '    "overall_sentiment": { "label": "positive|neutral|negative|mixed", "confidence": 0.0, "rationale": "string" },',
      '    "notable_tone_shifts": [ { "start_sec": 0.0, "end_sec": 0.0, "description": "string" } ],',
      '    "audio_quality": { "clarity": "good|fair|poor", "noise": "low|medium|high", "confidence": 0.0 },',
      '    "warnings": [ "string" ]',
      "  }",
      "}",
      languageHint ? `Language hint: ${languageHint}` : "",
      speakerHint ? `Speaker hints: ${speakerHint}` : "",
      extraNotes ? `Extra notes: ${extraNotes}` : ""
    ]
      .filter(Boolean)
      .join(" ");

    const responseSchema = {
      type: "OBJECT",
      properties: {
        speakers: {
          type: "ARRAY",
          items: {
            type: "OBJECT",
            properties: {
              id: { type: "STRING" },
              summary: { type: "STRING" },
              overall_sentiment: {
                type: "OBJECT",
                properties: {
                  label: { type: "STRING" },
                  confidence: { type: "NUMBER" },
                  rationale: { type: "STRING" }
                },
                required: ["label", "confidence"]
              },
              emotions: {
                type: "ARRAY",
                items: {
                  type: "OBJECT",
                  properties: {
                    label: { type: "STRING" },
                    confidence: { type: "NUMBER" },
                    evidence: { type: "STRING" }
                  },
                  required: ["label", "confidence"]
                }
              },
              tone_profile: { type: "ARRAY", items: { type: "STRING" } },
              segments: {
                type: "ARRAY",
                items: {
                  type: "OBJECT",
                  properties: {
                    start_sec: { type: "NUMBER" },
                    end_sec: { type: "NUMBER" },
                    transcript: { type: "STRING" },
                    sentiment: {
                      type: "OBJECT",
                      properties: {
                        label: { type: "STRING" },
                        confidence: { type: "NUMBER" },
                        rationale: { type: "STRING" }
                      },
                      required: ["label", "confidence"]
                    },
                    emotions: {
                      type: "ARRAY",
                      items: {
                        type: "OBJECT",
                        properties: {
                          label: { type: "STRING" },
                          confidence: { type: "NUMBER" },
                          evidence: { type: "STRING" }
                        },
                        required: ["label", "confidence"]
                      }
                    },
                    tone: { type: "ARRAY", items: { type: "STRING" } },
                    sarcasm: {
                      type: "OBJECT",
                      properties: {
                        is_sarcastic: { type: "BOOLEAN" },
                        confidence: { type: "NUMBER" },
                        reason: { type: "STRING" }
                      },
                      required: ["is_sarcastic", "confidence"]
                    }
                  },
                  required: ["start_sec", "end_sec", "transcript", "sentiment"]
                }
              },
              tone_changes: {
                type: "ARRAY",
                items: {
                  type: "OBJECT",
                  properties: {
                    start_sec: { type: "NUMBER" },
                    end_sec: { type: "NUMBER" },
                    from_tone: { type: "STRING" },
                    to_tone: { type: "STRING" },
                    reason: { type: "STRING" }
                  }
                }
              },
              sarcasm_flags: {
                type: "ARRAY",
                items: {
                  type: "OBJECT",
                  properties: {
                    start_sec: { type: "NUMBER" },
                    end_sec: { type: "NUMBER" },
                    text: { type: "STRING" },
                    confidence: { type: "NUMBER" },
                    reason: { type: "STRING" }
                  }
                }
              }
            },
            required: ["id", "overall_sentiment", "segments"]
          }
        },
        overall: {
          type: "OBJECT",
          properties: {
            summary: { type: "STRING" },
            overall_sentiment: {
              type: "OBJECT",
              properties: {
                label: { type: "STRING" },
                confidence: { type: "NUMBER" },
                rationale: { type: "STRING" }
              },
              required: ["label", "confidence"]
            },
            notable_tone_shifts: {
              type: "ARRAY",
              items: {
                type: "OBJECT",
                properties: {
                  start_sec: { type: "NUMBER" },
                  end_sec: { type: "NUMBER" },
                  description: { type: "STRING" }
                }
              }
            },
            audio_quality: {
              type: "OBJECT",
              properties: {
                clarity: { type: "STRING" },
                noise: { type: "STRING" },
                confidence: { type: "NUMBER" }
              }
            },
            warnings: { type: "ARRAY", items: { type: "STRING" } }
          },
          required: ["summary", "overall_sentiment"]
        }
      },
      required: ["speakers", "overall"]
    };

    const fileRef = await uploadToFilesApi({
      buffer: audioBuffer,
      mimeType: req.file.mimetype || "audio/wav",
      displayName: req.file.originalname || "uploaded-audio"
    });

    const response = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${MODEL}:generateContent`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-goog-api-key": API_KEY
        },
        body: JSON.stringify({
          system_instruction: {
            parts: [{ text: systemInstruction }]
          },
          contents: [
            {
              role: "user",
              parts: [
                { text: userPrompt },
                {
                  file_data: {
                    mime_type: fileRef.mimeType,
                    file_uri: fileRef.uri
                  }
                }
              ]
            }
          ],
          generation_config: {
            response_mime_type: "application/json",
            response_schema: responseSchema,
            temperature: 0.2
          }
        })
      }
    );

    if (!response.ok) {
      const errorText = await response.text();
      return res.status(500).json({
        error: "Gemini API error",
        detail: errorText
      });
    }

    const data = await response.json();
    const rawText =
      data?.candidates?.[0]?.content?.parts?.[0]?.text || "";

    const json = safeJsonParse(rawText);
    if (!json) {
      return res.status(200).json({
        warning: "Model response was not valid JSON. Raw text returned.",
        rawText
      });
    }

    return res.json(json);
  } catch (error) {
    return res.status(500).json({
      error: "Server error",
      detail: error?.message || String(error)
    });
  }
});

function safeJsonParse(text) {
  if (!text || typeof text !== "string") return null;
  const cleaned = text
    .replace(/^```json\s*/i, "")
    .replace(/^```\s*/i, "")
    .replace(/```\s*$/i, "")
    .trim();
  try {
    return JSON.parse(cleaned);
  } catch {
    return null;
  }
}

async function uploadToFilesApi({ buffer, mimeType, displayName }) {
  const startResponse = await fetch(
    "https://generativelanguage.googleapis.com/upload/v1beta/files",
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-goog-api-key": API_KEY,
        "X-Goog-Upload-Protocol": "resumable",
        "X-Goog-Upload-Command": "start",
        "X-Goog-Upload-Header-Content-Length": String(buffer.length),
        "X-Goog-Upload-Header-Content-Type": mimeType
      },
      body: JSON.stringify({
        file: {
          display_name: displayName
        }
      })
    }
  );

  if (!startResponse.ok) {
    const detail = await startResponse.text();
    throw new Error(`Files API start error: ${detail}`);
  }

  const uploadUrl = startResponse.headers.get("x-goog-upload-url");
  if (!uploadUrl) {
    throw new Error("Files API did not return an upload URL.");
  }

  const uploadResponse = await fetch(uploadUrl, {
    method: "POST",
    headers: {
      "Content-Length": String(buffer.length),
      "X-Goog-Upload-Offset": "0",
      "X-Goog-Upload-Command": "upload, finalize"
    },
    body: buffer
  });

  if (!uploadResponse.ok) {
    const detail = await uploadResponse.text();
    throw new Error(`Files API upload error: ${detail}`);
  }

  const payload = await uploadResponse.json();
  const file = payload?.file;
  if (!file?.uri) {
    throw new Error("Files API response missing file URI.");
  }

  return {
    uri: file.uri,
    mimeType: file.mime_type || mimeType
  };
}

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log(`Server running on http://localhost:${PORT}`);
});
