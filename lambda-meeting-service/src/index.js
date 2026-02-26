import express from "express";
import fs from "fs";
import { promises as fsp } from "fs";
import path from "path";
import os from "os";
import crypto from "crypto";
import { Readable } from "stream";
import { pipeline } from "stream/promises";
import { spawn } from "child_process";
import { lookup as lookupMime } from "mime-types";
import { S3Client, PutObjectCommand } from "@aws-sdk/client-s3";
import { Upload } from "@aws-sdk/lib-storage";

const app = express();
app.use(express.json({ limit: process.env.JSON_LIMIT || "10mb" }));

// API Key middleware - skip for health check
const API_KEY = process.env.API_KEY;
app.use((req, res, next) => {
  if (req.path === "/health") return next();
  
  const providedKey = req.headers["x-api-key"];
  if (!API_KEY || providedKey === API_KEY) {
    return next();
  }
  return res.status(401).json({ error: "Invalid or missing API key" });
});

const TMP_DIR = path.join(os.tmpdir(), "meeting-lambda");
// Create temp dir synchronously to avoid top-level await issues
fs.mkdirSync(TMP_DIR, { recursive: true });

const REQUIRED_ENV = [
  "S3_BUCKET",
  "S3_REGION",
  "S3_ACCESS_KEY_ID",
  "S3_SECRET_ACCESS_KEY",
  "GEMINI_API_KEY",
  "SP_TENANT_ID",
  "SP_CLIENT_ID",
  "SP_CLIENT_SECRET"
];

const {
  S3_BUCKET,
  S3_REGION,
  S3_PUBLIC_BASE_URL,
  S3_ACL,
  S3_ACCESS_KEY_ID,
  S3_SECRET_ACCESS_KEY,
  S3_SESSION_TOKEN,
  GEMINI_API_KEY,
  GEMINI_MODEL = "gemini-3-flash-preview",
  SP_TENANT_ID,
  SP_CLIENT_ID,
  SP_CLIENT_SECRET,
  SP_SITE_ID,
  SP_DRIVE_ID,
  SP_FOLDER_PATH,
  SP_HOSTNAME,
  SP_SITE_PATH,
  RETRY_MAX = "3",
  RETRY_BASE_MS = "500",
  AUDIO_FORMAT = "wav"
} = process.env;

const s3 = new S3Client({
  region: S3_REGION,
  credentials:
    S3_ACCESS_KEY_ID && S3_SECRET_ACCESS_KEY
      ? {
          accessKeyId: S3_ACCESS_KEY_ID,
          secretAccessKey: S3_SECRET_ACCESS_KEY,
          sessionToken: S3_SESSION_TOKEN || undefined
        }
      : undefined
});

const MEETINGS_PREFIX = "meeting sentiment analysis/meetings";
const AUDIOS_PREFIX = "meeting sentiment analysis/audios";

app.get("/health", (req, res) => {
  res.json({ ok: true });
});

app.get("/config", (req, res) => {
  const missing = REQUIRED_ENV.filter((key) => !process.env[key]);
  res.json({
    model: GEMINI_MODEL,
    missing_env: missing
  });
});

app.post("/sharepoint/meetings", async (req, res) => {
  try {
    const {
      fileName,
      s3FileName,
      shareUrl,
      filePath: rawFilePath,
      siteId,
      driveId,
      itemId
    } = req.body || {};
    if (!fileName && !shareUrl && !rawFilePath && !itemId) {
      return res.status(400).json({
        error:
          "Provide shareUrl, or itemId (with optional driveId/siteId), or filePath (and optional fileName)."
      });
    }

    // Normalize filePath to strip "Shared Documents/" prefix if present
    const filePath = rawFilePath ? normalizeSharePointPath(rawFilePath) : null;

    const resolvedFileName =
      fileName || (filePath ? path.basename(filePath) : "sharepoint-file");

    const parsedFromShare = shareUrl ? parseShareLinkForSite(shareUrl) : null;
    const effectiveHostname = SP_HOSTNAME || parsedFromShare?.hostname;
    const effectiveSitePath = SP_SITE_PATH || parsedFromShare?.sitePath;

    const accessToken = await getGraphAccessToken();
    let downloadUrl;

    if (shareUrl) {
      downloadUrl = await buildShareDownloadUrl({
        shareUrl,
        fileName,
        accessToken
      });
    } else if (itemId) {
      if (driveId) {
        downloadUrl = `https://graph.microsoft.com/v1.0/drives/${driveId}/items/${itemId}/content`;
      } else if (siteId) {
        downloadUrl = `https://graph.microsoft.com/v1.0/sites/${siteId}/drive/items/${itemId}/content`;
      } else if (effectiveHostname && effectiveSitePath) {
        const resolvedSiteId = await getSiteIdByPath(
          accessToken,
          effectiveHostname,
          effectiveSitePath
        );
        downloadUrl = `https://graph.microsoft.com/v1.0/sites/${resolvedSiteId}/drive/items/${itemId}/content`;
      } else {
        return res.status(500).json({
          error:
            "Missing SharePoint context for itemId. Provide driveId or siteId, set SP_HOSTNAME/SP_SITE_PATH, or provide a direct shareUrl (e.g. .../sites/SiteName/...)."
        });
      }
    } else if (filePath && driveId && siteId) {
      const encodedPath = encodePathSegments(filePath);
      downloadUrl = `https://graph.microsoft.com/v1.0/sites/${siteId}/drives/${driveId}/root:/${encodedPath}:/content`;
    } else if (filePath) {
      if (!effectiveHostname || !effectiveSitePath) {
        return res.status(500).json({
          error:
            "Missing SharePoint path-based config (SP_HOSTNAME, SP_SITE_PATH). Or provide a direct shareUrl (e.g. .../sites/SiteName/...)."
        });
      }
      const resolvedSiteId = await getSiteIdByPath(
        accessToken,
        effectiveHostname,
        effectiveSitePath
      );
      const encodedPath = encodePathSegments(filePath);
      downloadUrl = `https://graph.microsoft.com/v1.0/sites/${resolvedSiteId}/drive/root:/${encodedPath}:/content`;
    } else {
      if (!SP_SITE_ID || !SP_DRIVE_ID || !SP_FOLDER_PATH) {
        return res.status(500).json({
          error:
            "Missing SharePoint path-based config (SP_SITE_ID, SP_DRIVE_ID, SP_FOLDER_PATH)."
        });
      }
      const sharepointPath = buildSharepointPath(fileName);
      downloadUrl = `https://graph.microsoft.com/v1.0/sites/${SP_SITE_ID}/drives/${SP_DRIVE_ID}/root:/${sharepointPath}:/content`;
    }

    const key = `${MEETINGS_PREFIX}/${sanitizeFileName(
      s3FileName || resolvedFileName
    )}`;
    const contentType = lookupMime(resolvedFileName) || "application/octet-stream";

    // Stream directly from SharePoint to S3 (no temp file needed)
    const publicUrl = await streamSharePointToS3({
      downloadUrl,
      accessToken,
      bucket: S3_BUCKET,
      key,
      contentType
    });

    return res.json({
      key,
      publicUrl
    });
  } catch (error) {
    return res.status(500).json({
      error: "Failed to transfer meeting recording.",
      detail: error?.message || String(error)
    });
  }
});

app.post("/meetings/extract-audio", async (req, res) => {
  try {
    const { videoUrl, outputName } = req.body || {};
    if (!videoUrl) {
      return res.status(400).json({ error: "videoUrl is required." });
    }

    const inputPath = path.join(TMP_DIR, `${crypto.randomUUID()}-video`);
    const outputExt = normalizeAudioExt(AUDIO_FORMAT);
    const outputPath = path.join(
      TMP_DIR,
      `${crypto.randomUUID()}-audio.${outputExt}`
    );

    await downloadToFile(videoUrl, inputPath);
    await extractAudio(inputPath, outputPath, outputExt);

    const fileName =
      outputName || `audio-${Date.now()}.${outputExt}`;
    const key = `${AUDIOS_PREFIX}/${sanitizeFileName(fileName)}`;
    const contentType = lookupMime(outputPath) || "audio/wav";
    const publicUrl = await uploadFileToS3({
      filePath: outputPath,
      key,
      contentType
    });

    await safeUnlink(inputPath);
    await safeUnlink(outputPath);

    return res.json({
      key,
      publicUrl
    });
  } catch (error) {
    return res.status(500).json({
      error: "Failed to extract audio.",
      detail: error?.message || String(error)
    });
  }
});

app.post("/analysis/gemini", async (req, res) => {
  try {
    const { audioUrl, prompt, mimeType } = req.body || {};
    if (!audioUrl || !prompt) {
      return res
        .status(400)
        .json({ error: "audioUrl and prompt are required." });
    }

    if (!GEMINI_API_KEY) {
      return res
        .status(500)
        .json({ error: "Missing GEMINI_API_KEY in environment." });
    }

    const audioBuffer = await downloadToBuffer(audioUrl);
    const resolvedMime =
      mimeType || lookupMime(audioUrl) || "audio/wav";

    const fileRef = await uploadToFilesApi({
      buffer: audioBuffer,
      mimeType: resolvedMime,
      displayName: "meeting-audio"
    });

    const response = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-goog-api-key": GEMINI_API_KEY
        },
        body: JSON.stringify({
          contents: [
            {
              role: "user",
              parts: [
                { text: prompt },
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
      return res.json({
        warning: "Model response was not valid JSON. Raw text returned.",
        rawText
      });
    }

    return res.json(json);
  } catch (error) {
    return res.status(500).json({
      error: "Failed to analyze audio.",
      detail: error?.message || String(error)
    });
  }
});

function sanitizeFileName(name) {
  const base = path.basename(name || "file");
  return base.replace(/[^\w.\- ]/g, "_");
}

function normalizeAudioExt(ext) {
  const normalized = String(ext || "wav").toLowerCase();
  if (["wav", "mp3", "m4a"].includes(normalized)) return normalized;
  return "wav";
}

function encodePathSegments(filePath) {
  return filePath
    .split("/")
    .filter(Boolean)
    .map((segment) => encodeURIComponent(segment))
    .join("/");
}

function normalizeSharePointPath(filePath) {
  // Normalize slashes and trim
  let normalized = String(filePath || "")
    .replace(/\\/g, "/")
    .trim()
    .replace(/^\/+/, "");

  // Common document library prefixes to strip (case-insensitive)
  const prefixes = [
    "Shared Documents/",
    "shared documents/",
    "Documents/",
    "documents/"
  ];

  for (const prefix of prefixes) {
    if (normalized.toLowerCase().startsWith(prefix.toLowerCase())) {
      normalized = normalized.slice(prefix.length);
      break;
    }
  }

  return normalized;
}

function buildSharepointPath(fileName) {
  const basePath = String(SP_FOLDER_PATH || "").replace(/^\/+|\/+$/g, "");
  const filePath = [basePath, fileName].filter(Boolean).join("/");
  return encodePathSegments(filePath);
}

function normalizeSitePath(sitePath) {
  const trimmed = String(sitePath || "").trim();
  if (!trimmed) return "";
  if (trimmed.startsWith("/")) return trimmed;
  return `/${trimmed}`;
}

async function getSiteIdByPath(
  accessToken,
  hostname = SP_HOSTNAME,
  sitePathEnv = SP_SITE_PATH
) {
  const sitePath = normalizeSitePath(sitePathEnv);
  const url = `https://graph.microsoft.com/v1.0/sites/${hostname}:${sitePath}`;
  const response = await fetch(url, {
    headers: { Authorization: `Bearer ${accessToken}` }
  });

  if (!response.ok) {
    const detail = await response.text();
    throw new Error(`Site lookup error: ${detail}`);
  }

  const data = await response.json();
  if (!data?.id) {
    throw new Error("Site lookup response missing id.");
  }
  return data.id;
}

/**
 * Deduce SharePoint hostname and site path from a share link when possible.
 * Works for direct/canonical URLs like:
 *   https://tenant.sharepoint.com/sites/SiteName/Shared%20Documents/...
 *   https://tenant.sharepoint.com/sites/SiteName/...
 * Returns { hostname, sitePath } or null for short share links (e.g. /:x:/s/...).
 */
function parseShareLinkForSite(shareUrl) {
  if (!shareUrl || typeof shareUrl !== "string") return null;
  let url;
  try {
    url = new URL(shareUrl.trim());
  } catch {
    return null;
  }
  const hostname = url.hostname.toLowerCase();
  if (!hostname.endsWith(".sharepoint.com")) return null;
  const pathname = url.pathname;
  const sitesMatch = pathname.match(/^\/sites\/([^/]+)/i);
  if (sitesMatch) {
    return {
      hostname,
      sitePath: `/sites/${sitesMatch[1]}`
    };
  }
  return null;
}

function encodeShareUrl(shareUrl) {
  const base64 = Buffer.from(shareUrl, "utf8").toString("base64");
  return `u!${base64.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "")}`;
}

async function buildShareDownloadUrl({ shareUrl, fileName, accessToken }) {
  const shareId = encodeShareUrl(shareUrl);
  const headers = { Authorization: `Bearer ${accessToken}` };
  const itemResponse = await fetch(
    `https://graph.microsoft.com/v1.0/shares/${shareId}/driveItem`,
    { headers }
  );

  if (!itemResponse.ok) {
    const detail = await itemResponse.text();
    throw new Error(`Share lookup error: ${detail}`);
  }

  const item = await itemResponse.json();
  if (item?.file && item?.["@microsoft.graph.downloadUrl"]) {
    return item["@microsoft.graph.downloadUrl"];
  }

  if (!item?.folder) {
    throw new Error("Share URL is not a file or folder.");
  }

  if (!fileName) {
    throw new Error("shareUrl points to a folder; fileName is required.");
  }

  const childrenResponse = await fetch(
    `https://graph.microsoft.com/v1.0/shares/${shareId}/driveItem/children`,
    { headers }
  );

  if (!childrenResponse.ok) {
    const detail = await childrenResponse.text();
    throw new Error(`Share children lookup error: ${detail}`);
  }

  const children = await childrenResponse.json();
  const match = (children?.value || []).find(
    (child) => child?.name === fileName
  );

  if (!match?.id) {
    throw new Error("File not found in shared folder.");
  }

  return `https://graph.microsoft.com/v1.0/shares/${shareId}/driveItem/items/${match.id}/content`;
}

function buildPublicUrl(key) {
  const encodedKey = key
    .split("/")
    .map((segment) => encodeURIComponent(segment))
    .join("/");

  if (S3_PUBLIC_BASE_URL) {
    return `${S3_PUBLIC_BASE_URL.replace(/\/+$/g, "")}/${encodedKey}`;
  }

  if (S3_REGION) {
    return `https://${S3_BUCKET}.s3.${S3_REGION}.amazonaws.com/${encodedKey}`;
  }

  return `https://${S3_BUCKET}.s3.amazonaws.com/${encodedKey}`;
}

async function getGraphAccessToken() {
  const tokenUrl = `https://login.microsoftonline.com/${SP_TENANT_ID}/oauth2/v2.0/token`;
  const body = new URLSearchParams({
    client_id: SP_CLIENT_ID,
    client_secret: SP_CLIENT_SECRET,
    scope: "https://graph.microsoft.com/.default",
    grant_type: "client_credentials"
  });

  const response = await fetch(tokenUrl, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body
  });

  if (!response.ok) {
    const detail = await response.text();
    throw new Error(`Graph token error: ${detail}`);
  }

  const data = await response.json();
  if (!data.access_token) {
    throw new Error("Graph token response missing access_token.");
  }

  return data.access_token;
}

async function downloadToFile(url, filePath, headers = {}) {
  await withRetry(async () => {
    await safeUnlink(filePath);
    const response = await fetch(url, { headers });
    if (!response.ok) {
      throw new Error(
        `Download failed (${response.status}): ${response.statusText}`
      );
    }

    if (!response.body) {
      throw new Error("Download response missing body.");
    }

    const nodeStream = Readable.fromWeb(response.body);
    await pipeline(nodeStream, fs.createWriteStream(filePath));
  }, "download");
}

async function downloadToBuffer(url) {
  return withRetry(async () => {
    const response = await fetch(url);
    if (!response.ok) {
      throw new Error(
        `Download failed (${response.status}): ${response.statusText}`
      );
    }
    const arrayBuffer = await response.arrayBuffer();
    return Buffer.from(arrayBuffer);
  }, "download-buffer");
}

async function extractAudio(inputPath, outputPath, outputExt) {
  const args = ["-y", "-i", inputPath, "-vn"];

  if (outputExt === "mp3") {
    args.push("-codec:a", "libmp3lame", "-q:a", "4");
  } else if (outputExt === "m4a") {
    args.push("-codec:a", "aac", "-b:a", "128k");
  } else {
    args.push("-acodec", "pcm_s16le", "-ar", "16000", "-ac", "1");
  }

  args.push(outputPath);
  await runCommand("ffmpeg", args);
}

async function runCommand(command, args) {
  await new Promise((resolve, reject) => {
    const proc = spawn(command, args, { stdio: "inherit" });
    proc.on("error", reject);
    proc.on("close", (code) => {
      if (code === 0) return resolve();
      return reject(new Error(`${command} exited with code ${code}`));
    });
  });
}

async function uploadFileToS3({ filePath, key, contentType }) {
  await withRetry(async () => {
    const body = fs.createReadStream(filePath);
    const command = new PutObjectCommand({
      Bucket: S3_BUCKET,
      Key: key,
      Body: body,
      ContentType: contentType,
      ACL: S3_ACL || undefined
    });
    await s3.send(command);
  }, "s3-upload");

  return buildPublicUrl(key);
}

async function streamSharePointToS3({ downloadUrl, accessToken, bucket, key, contentType }) {
  return withRetry(async () => {
    const response = await fetch(downloadUrl, {
      headers: { Authorization: `Bearer ${accessToken}` }
    });

    if (!response.ok) {
      throw new Error(
        `Download failed (${response.status}): ${response.statusText}`
      );
    }

    if (!response.body) {
      throw new Error("Download response missing body.");
    }

    // Get content length if available for progress tracking
    const contentLength = response.headers.get("content-length");
    if (contentLength) {
      console.log(`Streaming ${(Number(contentLength) / 1024 / 1024).toFixed(2)} MB to S3...`);
    }

    // Stream directly to S3 using multipart upload
    const upload = new Upload({
      client: s3,
      params: {
        Bucket: bucket,
        Key: key,
        Body: Readable.fromWeb(response.body),
        ContentType: contentType,
        ACL: S3_ACL || undefined
      },
      // Multipart settings: 50MB chunks, 4 concurrent uploads
      partSize: 50 * 1024 * 1024,
      queueSize: 4,
      leavePartsOnError: false
    });

    upload.on("httpUploadProgress", (progress) => {
      const loaded = (progress.loaded / 1024 / 1024).toFixed(2);
      const total = progress.total ? (progress.total / 1024 / 1024).toFixed(2) : "?";
      console.log(`Upload progress: ${loaded} MB / ${total} MB`);
    });

    await upload.done();
    return buildPublicUrl(key);
  }, "stream-to-s3");
}

async function safeUnlink(filePath) {
  await fsp.unlink(filePath).catch(() => {});
}

async function withRetry(task, label) {
  const maxAttempts = Math.max(1, Number(RETRY_MAX) || 1);
  const baseDelay = Math.max(0, Number(RETRY_BASE_MS) || 0);
  let attempt = 0;
  let lastError;

  while (attempt < maxAttempts) {
    try {
      return await task();
    } catch (error) {
      lastError = error;
      attempt += 1;
      if (attempt >= maxAttempts) break;
      const delay = baseDelay * Math.pow(2, attempt - 1);
      if (delay > 0) {
        await new Promise((resolve) => setTimeout(resolve, delay));
      }
    }
  }

  const prefix = label ? `${label} failed after ${maxAttempts} attempts` : "Failed after retries";
  const message = lastError?.message || String(lastError);
  throw new Error(`${prefix}: ${message}`);
}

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
        "x-goog-api-key": GEMINI_API_KEY,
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

// Export app for Lambda handler
export { app };

// Only start server when running locally (not in Lambda)
if (process.env.AWS_LAMBDA_FUNCTION_NAME === undefined) {
  const PORT = process.env.PORT || 4000;
  app.listen(PORT, () => {
    console.log(`Meeting lambda service running on port ${PORT}`);
  });
}
