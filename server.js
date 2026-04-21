// ═══════════════════════════════════════════════════════════════
// TRUTH SCANNER v1.0 — Backend Server
// AI-Powered Fake News Detection System
// ═══════════════════════════════════════════════════════════════

require('dotenv').config();
const express = require('express');
const cors = require('cors');
const rateLimit = require('express-rate-limit');
const axios = require('axios');
const Groq = require('groq-sdk');
const Anthropic = require('@anthropic-ai/sdk');
const path = require('path');

const app = express();
const PORT = process.env.PORT || 3000;

// ── Middleware ─────────────────────────────────────────────────
app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true }));

// CORS — restricted to localhost in dev
app.use(cors({
  origin: [
    'http://localhost:3000',
    'http://127.0.0.1:3000',
    'http://localhost:5500',
    'http://127.0.0.1:5500'
  ],
  methods: ['GET', 'POST'],
  credentials: true
}));

// Rate limiting — 10 requests per minute per IP
const analysisLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 10,
  message: {
    error: 'Too many requests. Please wait a minute before trying again.',
    retryAfter: 60
  },
  standardHeaders: true,
  legacyHeaders: false
});

// Serve static files (index.html)
app.use(express.static(path.join(__dirname)));

// ── API Clients ───────────────────────────────────────────────
let groqClient = null;
let anthropicClient = null;

if (process.env.GROQ_API_KEY) {
  groqClient = new Groq({ apiKey: process.env.GROQ_API_KEY });
}

if (process.env.ANTHROPIC_API_KEY) {
  anthropicClient = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });
}

const NEWS_API_KEY = process.env.NEWS_API_KEY || '';

// ── Input Sanitization ───────────────────────────────────────
function sanitizeInput(text) {
  if (typeof text !== 'string') return '';
  // Remove potential injection patterns, keep meaningful text
  return text
    .replace(/<script[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(/<[^>]*>/g, '')
    .replace(/javascript:/gi, '')
    .replace(/on\w+\s*=/gi, '')
    .trim()
    .substring(0, 10000); // Max 10k chars
}

// ── AI Prompt Builder ─────────────────────────────────────────
function buildAnalysisPrompt(text, language) {
  const langInstruction = language && language.toLowerCase() !== 'english'
    ? `The input text is in ${language}. Analyze it in that language. Provide the summary in BOTH ${language} AND English. The verdict, bias, and claim verdicts must always be in English.`
    : 'The input text is in English. Respond in English.';

  return `You are an expert fact-checker and media literacy analyst. Analyze the following news text for authenticity.

${langInstruction}

TEXT TO ANALYZE:
"""
${text}
"""

You MUST respond with ONLY valid JSON (no markdown, no code blocks, no extra text). Use this exact structure:
{
  "verdict": "REAL" or "FAKE" or "UNVERIFIED",
  "confidence": <number 0-100>,
  "summary": "<2-3 sentence summary of your analysis>",
  "red_flags": ["<flag1>", "<flag2>", ...],
  "recommendation": "<what should the reader do>",
  "bias": "LEFT" or "RIGHT" or "NEUTRAL",
  "emotional_language": ["<manipulative phrase 1>", "<manipulative phrase 2>", ...],
  "claims": [
    {"claim": "<specific factual claim>", "verdict": "VERIFIED" or "UNVERIFIED" or "FALSE"},
    {"claim": "<specific factual claim>", "verdict": "VERIFIED" or "UNVERIFIED" or "FALSE"},
    {"claim": "<specific factual claim>", "verdict": "VERIFIED" or "UNVERIFIED" or "FALSE"}
  ]
}

Rules:
- Extract 3 to 5 specific factual claims from the text
- Be critical and thorough
- If the text has hallmarks of misinformation (sensational language, no sources, emotional manipulation), flag it
- If you genuinely cannot determine truthfulness, use UNVERIFIED
- confidence should reflect how certain you are about your verdict
- Respond with ONLY the JSON object, nothing else`;
}

// ── Parse AI Response ─────────────────────────────────────────
function parseAIResponse(responseText) {
  try {
    // Try direct parse first
    return JSON.parse(responseText);
  } catch (e) {
    // Try extracting JSON from markdown code blocks
    const jsonMatch = responseText.match(/```(?:json)?\s*([\s\S]*?)```/);
    if (jsonMatch) {
      try {
        return JSON.parse(jsonMatch[1].trim());
      } catch (e2) { /* fall through */ }
    }
    // Try finding JSON object pattern
    const objMatch = responseText.match(/\{[\s\S]*\}/);
    if (objMatch) {
      try {
        return JSON.parse(objMatch[0]);
      } catch (e3) { /* fall through */ }
    }
    return null;
  }
}

// ── Groq Analysis ─────────────────────────────────────────────
async function analyzeWithGroq(text, language) {
  if (!groqClient) {
    throw new Error('Groq API key not configured');
  }

  const completion = await groqClient.chat.completions.create({
    model: 'llama-3.3-70b-versatile',
    messages: [
      {
        role: 'system',
        content: 'You are a fact-checking AI. Always respond with valid JSON only. No markdown, no explanations outside JSON.'
      },
      {
        role: 'user',
        content: buildAnalysisPrompt(text, language)
      }
    ],
    temperature: 0.3,
    max_tokens: 2000,
    top_p: 0.9
  });

  const raw = completion.choices[0]?.message?.content || '';
  const parsed = parseAIResponse(raw);
  if (!parsed) {
    throw new Error('Failed to parse Groq response');
  }
  return parsed;
}

// ── Anthropic Claude Analysis ─────────────────────────────────
async function analyzeWithClaude(text, language) {
  if (!anthropicClient) {
    throw new Error('Anthropic API key not configured');
  }

  const message = await anthropicClient.messages.create({
    model: 'claude-haiku-4-5-20251001',
    max_tokens: 2000,
    messages: [
      {
        role: 'user',
        content: buildAnalysisPrompt(text, language)
      }
    ]
  });

  const raw = message.content[0]?.text || '';
  const parsed = parseAIResponse(raw);
  if (!parsed) {
    throw new Error('Failed to parse Claude response');
  }
  return parsed;
}

// ── NewsAPI Cross-Reference ───────────────────────────────────
async function crossReferenceNews(text) {
  if (!NEWS_API_KEY) {
    return { articles: [], totalResults: 0, error: 'NewsAPI key not configured' };
  }

  try {
    // Extract keywords — take first 5 meaningful words (>3 chars)
    const stopWords = new Set(['the', 'and', 'for', 'are', 'but', 'not', 'you', 'all',
      'can', 'had', 'her', 'was', 'one', 'our', 'out', 'has', 'have', 'from',
      'they', 'been', 'said', 'each', 'which', 'their', 'will', 'other', 'about',
      'many', 'then', 'them', 'these', 'some', 'would', 'make', 'like', 'into',
      'could', 'time', 'very', 'when', 'come', 'what', 'with', 'this', 'that',
      'just', 'also', 'than', 'after', 'over', 'such', 'most', 'only', 'being']);

    const keywords = text
      .replace(/[^a-zA-Z0-9\s]/g, ' ')
      .split(/\s+/)
      .filter(w => w.length > 3 && !stopWords.has(w.toLowerCase()))
      .slice(0, 5)
      .join(' ');

    if (!keywords.trim()) {
      return { articles: [], totalResults: 0 };
    }

    const response = await axios.get('https://newsapi.org/v2/everything', {
      params: {
        q: keywords,
        sortBy: 'relevancy',
        pageSize: 10,
        language: 'en',
        apiKey: NEWS_API_KEY
      },
      timeout: 10000
    });

    const articles = (response.data.articles || []).map(a => ({
      title: a.title,
      source: a.source?.name || 'Unknown',
      url: a.url,
      publishedAt: a.publishedAt
    }));

    return {
      articles,
      totalResults: response.data.totalResults || 0
    };
  } catch (error) {
    console.error('NewsAPI error:', error.message);
    return { articles: [], totalResults: 0, error: error.message };
  }
}

// ── Combine Results ───────────────────────────────────────────
function combineResults(groqResult, claudeResult, newsResult) {
  const combined = {
    verdict: 'UNVERIFIED',
    confidence: 50,
    summary: '',
    red_flags: [],
    recommendation: '',
    bias: 'NEUTRAL',
    emotional_language: [],
    claims: [],
    sources: newsResult,
    models: {
      groq: groqResult ? 'success' : 'failed',
      claude: claudeResult ? 'success' : 'failed'
    }
  };

  if (groqResult && claudeResult) {
    // Both models responded
    // If they disagree on verdict → force UNVERIFIED
    if (groqResult.verdict !== claudeResult.verdict) {
      combined.verdict = 'UNVERIFIED';
    } else {
      combined.verdict = groqResult.verdict || 'UNVERIFIED';
    }

    // Average confidence
    const gConf = Number(groqResult.confidence) || 50;
    const cConf = Number(claudeResult.confidence) || 50;
    combined.confidence = Math.round((gConf + cConf) / 2);

    // Combine summaries
    combined.summary = groqResult.summary || claudeResult.summary || '';
    if (groqResult.summary && claudeResult.summary && groqResult.summary !== claudeResult.summary) {
      combined.summary = `[Groq Analysis] ${groqResult.summary}\n\n[Claude Analysis] ${claudeResult.summary}`;
    }

    // Merge and deduplicate red flags
    const allFlags = [...(groqResult.red_flags || []), ...(claudeResult.red_flags || [])];
    combined.red_flags = [...new Set(allFlags)];

    // Use more detailed recommendation
    combined.recommendation = (groqResult.recommendation?.length || 0) >= (claudeResult.recommendation?.length || 0)
      ? groqResult.recommendation
      : claudeResult.recommendation;

    // Bias — if both agree, use it; otherwise NEUTRAL
    if (groqResult.bias === claudeResult.bias) {
      combined.bias = groqResult.bias || 'NEUTRAL';
    } else {
      combined.bias = 'NEUTRAL';
    }

    // Merge emotional language
    const allEmotional = [...(groqResult.emotional_language || []), ...(claudeResult.emotional_language || [])];
    combined.emotional_language = [...new Set(allEmotional)];

    // Merge claims, prefer more detailed claims, deduplicate by content similarity
    const allClaims = [...(groqResult.claims || []), ...(claudeResult.claims || [])];
    const seenClaims = new Set();
    combined.claims = allClaims.filter(c => {
      const key = (c.claim || '').toLowerCase().substring(0, 50);
      if (seenClaims.has(key)) return false;
      seenClaims.add(key);
      return true;
    }).slice(0, 5);

  } else if (groqResult) {
    // Only Groq succeeded
    Object.assign(combined, groqResult);
    combined.sources = newsResult;
    combined.models = { groq: 'success', claude: 'failed' };
  } else if (claudeResult) {
    // Only Claude succeeded
    Object.assign(combined, claudeResult);
    combined.sources = newsResult;
    combined.models = { groq: 'failed', claude: 'success' };
  }

  // Ensure verdict is valid
  if (!['REAL', 'FAKE', 'UNVERIFIED'].includes(combined.verdict)) {
    combined.verdict = 'UNVERIFIED';
  }
  // Clamp confidence
  combined.confidence = Math.max(0, Math.min(100, combined.confidence));

  return combined;
}

// ═══════════════════════════════════════════════════════════════
// ROUTES
// ═══════════════════════════════════════════════════════════════

// Health check
app.get('/api/health', (req, res) => {
  res.json({
    status: 'online',
    version: '1.0.0',
    services: {
      groq: !!groqClient,
      anthropic: !!anthropicClient,
      newsapi: !!NEWS_API_KEY
    },
    timestamp: new Date().toISOString()
  });
});

// Main analysis endpoint
app.post('/api/analyze', analysisLimiter, async (req, res) => {
  try {
    const { text, language, imageUrl } = req.body;

    if (!text || typeof text !== 'string' || text.trim().length < 10) {
      return res.status(400).json({
        error: 'Please provide at least 10 characters of text to analyze.'
      });
    }

    const sanitizedText = sanitizeInput(text);
    const lang = sanitizeInput(language || 'english');

    console.log(`\n[SCAN] New analysis request (${sanitizedText.length} chars, lang: ${lang})`);

    // Run Groq, Claude, and NewsAPI in PARALLEL
    const [groqResult, claudeResult, newsResult] = await Promise.allSettled([
      analyzeWithGroq(sanitizedText, lang),
      analyzeWithClaude(sanitizedText, lang),
      crossReferenceNews(sanitizedText)
    ]);

    const groqData = groqResult.status === 'fulfilled' ? groqResult.value : null;
    const claudeData = claudeResult.status === 'fulfilled' ? claudeResult.value : null;
    const newsData = newsResult.status === 'fulfilled' ? newsResult.value : { articles: [], totalResults: 0 };

    if (groqResult.status === 'rejected') {
      console.error('[GROQ ERROR]', groqResult.reason?.message || groqResult.reason);
    }
    if (claudeResult.status === 'rejected') {
      console.error('[CLAUDE ERROR]', claudeResult.reason?.message || claudeResult.reason);
    }
    if (newsResult.status === 'rejected') {
      console.error('[NEWS ERROR]', newsResult.reason?.message || newsResult.reason);
    }

    // If both AI models failed
    if (!groqData && !claudeData) {
      return res.status(503).json({
        error: 'Both AI models failed to respond. Please try again later.',
        details: {
          groq: groqResult.reason?.message || 'Unknown error',
          claude: claudeResult.reason?.message || 'Unknown error'
        }
      });
    }

    // Combine results
    const combined = combineResults(groqData, claudeData, newsData);
    combined.timestamp = new Date().toISOString();
    combined.inputLength = sanitizedText.length;
    combined.language = lang;

    console.log(`[RESULT] Verdict: ${combined.verdict} | Confidence: ${combined.confidence}% | Models: Groq(${combined.models.groq}), Claude(${combined.models.claude})`);

    res.json(combined);

  } catch (error) {
    console.error('[FATAL ERROR]', error);
    res.status(500).json({
      error: 'Internal server error. Please try again.',
      details: error.message
    });
  }
});

// Catch-all: serve index.html for any unmatched route
app.get('*', (req, res) => {
  res.sendFile(path.join(__dirname, 'index.html'));
});

// ── Start Server ──────────────────────────────────────────────
app.listen(PORT, () => {
  console.log(`
  ╔═══════════════════════════════════════════════════╗
  ║         TRUTH SCANNER v1.0 — SERVER ONLINE        ║
  ╠═══════════════════════════════════════════════════╣
  ║  Port:      ${String(PORT).padEnd(37)}║
  ║  Groq:      ${groqClient ? '✅ Connected'.padEnd(37) : '❌ No API Key'.padEnd(37)}║
  ║  Claude:    ${anthropicClient ? '✅ Connected'.padEnd(37) : '❌ No API Key'.padEnd(37)}║
  ║  NewsAPI:   ${NEWS_API_KEY ? '✅ Connected'.padEnd(37) : '❌ No API Key'.padEnd(37)}║
  ╠═══════════════════════════════════════════════════╣
  ║  Open: http://localhost:${PORT}                      ║
  ╚═══════════════════════════════════════════════════╝
  `);
});
