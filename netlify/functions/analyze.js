// ═══════════════════════════════════════════════════════════════
// TRUTH SCANNER v1.0 — Netlify Serverless Function: /api/analyze
// ═══════════════════════════════════════════════════════════════

const Groq = require('groq-sdk');
const Anthropic = require('@anthropic-ai/sdk');
const axios = require('axios');

// ── Rate limiting (in-memory, per function instance) ──────────
const rateLimitMap = new Map();
const RATE_LIMIT_WINDOW = 60000; // 1 minute
const RATE_LIMIT_MAX = 10;

function checkRateLimit(ip) {
  const now = Date.now();
  const entry = rateLimitMap.get(ip);
  if (!entry || now - entry.start > RATE_LIMIT_WINDOW) {
    rateLimitMap.set(ip, { start: now, count: 1 });
    return true;
  }
  if (entry.count >= RATE_LIMIT_MAX) return false;
  entry.count++;
  return true;
}

// ── Input Sanitization ───────────────────────────────────────
function sanitizeInput(text) {
  if (typeof text !== 'string') return '';
  return text
    .replace(/<script[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(/<[^>]*>/g, '')
    .replace(/javascript:/gi, '')
    .replace(/on\w+\s*=/gi, '')
    .trim()
    .substring(0, 10000);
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
    return JSON.parse(responseText);
  } catch (e) {
    const jsonMatch = responseText.match(/```(?:json)?\s*([\s\S]*?)```/);
    if (jsonMatch) {
      try { return JSON.parse(jsonMatch[1].trim()); } catch (e2) { /* fall through */ }
    }
    const objMatch = responseText.match(/\{[\s\S]*\}/);
    if (objMatch) {
      try { return JSON.parse(objMatch[0]); } catch (e3) { /* fall through */ }
    }
    return null;
  }
}

// ── Groq Analysis ─────────────────────────────────────────────
async function analyzeWithGroq(text, language) {
  const apiKey = process.env.GROQ_API_KEY;
  if (!apiKey) throw new Error('Groq API key not configured');

  const groqClient = new Groq({ apiKey });
  const completion = await groqClient.chat.completions.create({
    model: 'llama-3.3-70b-versatile',
    messages: [
      { role: 'system', content: 'You are a fact-checking AI. Always respond with valid JSON only. No markdown, no explanations outside JSON.' },
      { role: 'user', content: buildAnalysisPrompt(text, language) }
    ],
    temperature: 0.3,
    max_tokens: 2000,
    top_p: 0.9
  });

  const raw = completion.choices[0]?.message?.content || '';
  const parsed = parseAIResponse(raw);
  if (!parsed) throw new Error('Failed to parse Groq response');
  return parsed;
}

// ── Anthropic Claude Analysis ─────────────────────────────────
async function analyzeWithClaude(text, language) {
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) throw new Error('Anthropic API key not configured');

  const anthropicClient = new Anthropic({ apiKey });
  const message = await anthropicClient.messages.create({
    model: 'claude-haiku-4-5-20251001',
    max_tokens: 2000,
    messages: [{ role: 'user', content: buildAnalysisPrompt(text, language) }]
  });

  const raw = message.content[0]?.text || '';
  const parsed = parseAIResponse(raw);
  if (!parsed) throw new Error('Failed to parse Claude response');
  return parsed;
}

// ── NewsAPI Cross-Reference ───────────────────────────────────
async function crossReferenceNews(text) {
  const apiKey = process.env.NEWS_API_KEY;
  if (!apiKey) return { articles: [], totalResults: 0, error: 'NewsAPI key not configured' };

  try {
    const stopWords = new Set(['the','and','for','are','but','not','you','all','can','had','her','was','one','our','out','has','have','from','they','been','said','each','which','their','will','other','about','many','then','them','these','some','would','make','like','into','could','time','very','when','come','what','with','this','that','just','also','than','after','over','such','most','only','being']);
    const keywords = text.replace(/[^a-zA-Z0-9\s]/g, ' ').split(/\s+/)
      .filter(w => w.length > 3 && !stopWords.has(w.toLowerCase())).slice(0, 5).join(' ');
    if (!keywords.trim()) return { articles: [], totalResults: 0 };

    const response = await axios.get('https://newsapi.org/v2/everything', {
      params: { q: keywords, sortBy: 'relevancy', pageSize: 10, language: 'en', apiKey },
      timeout: 10000
    });

    const articles = (response.data.articles || []).map(a => ({
      title: a.title, source: a.source?.name || 'Unknown', url: a.url, publishedAt: a.publishedAt
    }));
    return { articles, totalResults: response.data.totalResults || 0 };
  } catch (error) {
    return { articles: [], totalResults: 0, error: error.message };
  }
}

// ── Combine Results ───────────────────────────────────────────
function combineResults(groqResult, claudeResult, newsResult) {
  const combined = {
    verdict: 'UNVERIFIED', confidence: 50, summary: '', red_flags: [],
    recommendation: '', bias: 'NEUTRAL', emotional_language: [], claims: [],
    sources: newsResult, models: { groq: groqResult ? 'success' : 'failed', claude: claudeResult ? 'success' : 'failed' }
  };

  if (groqResult && claudeResult) {
    combined.verdict = groqResult.verdict !== claudeResult.verdict ? 'UNVERIFIED' : (groqResult.verdict || 'UNVERIFIED');
    const gConf = Number(groqResult.confidence) || 50;
    const cConf = Number(claudeResult.confidence) || 50;
    combined.confidence = Math.round((gConf + cConf) / 2);
    combined.summary = groqResult.summary || claudeResult.summary || '';
    if (groqResult.summary && claudeResult.summary && groqResult.summary !== claudeResult.summary) {
      combined.summary = `[Groq Analysis] ${groqResult.summary}\n\n[Claude Analysis] ${claudeResult.summary}`;
    }
    combined.red_flags = [...new Set([...(groqResult.red_flags || []), ...(claudeResult.red_flags || [])])];
    combined.recommendation = (groqResult.recommendation?.length || 0) >= (claudeResult.recommendation?.length || 0)
      ? groqResult.recommendation : claudeResult.recommendation;
    combined.bias = groqResult.bias === claudeResult.bias ? (groqResult.bias || 'NEUTRAL') : 'NEUTRAL';
    combined.emotional_language = [...new Set([...(groqResult.emotional_language || []), ...(claudeResult.emotional_language || [])])];
    const allClaims = [...(groqResult.claims || []), ...(claudeResult.claims || [])];
    const seenClaims = new Set();
    combined.claims = allClaims.filter(c => {
      const key = (c.claim || '').toLowerCase().substring(0, 50);
      if (seenClaims.has(key)) return false;
      seenClaims.add(key);
      return true;
    }).slice(0, 5);
  } else if (groqResult) {
    Object.assign(combined, groqResult);
    combined.sources = newsResult;
    combined.models = { groq: 'success', claude: 'failed' };
  } else if (claudeResult) {
    Object.assign(combined, claudeResult);
    combined.sources = newsResult;
    combined.models = { groq: 'failed', claude: 'success' };
  }

  if (!['REAL', 'FAKE', 'UNVERIFIED'].includes(combined.verdict)) combined.verdict = 'UNVERIFIED';
  combined.confidence = Math.max(0, Math.min(100, combined.confidence));
  return combined;
}

// ═══════════════════════════════════════════════════════════════
// NETLIFY FUNCTION HANDLER
// ═══════════════════════════════════════════════════════════════
exports.handler = async (event, context) => {
  // CORS headers
  const headers = {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Content-Type': 'application/json'
  };

  // Handle preflight
  if (event.httpMethod === 'OPTIONS') {
    return { statusCode: 204, headers, body: '' };
  }

  if (event.httpMethod !== 'POST') {
    return { statusCode: 405, headers, body: JSON.stringify({ error: 'Method not allowed' }) };
  }

  // Rate limiting
  const ip = event.headers['x-forwarded-for'] || event.headers['client-ip'] || 'unknown';
  if (!checkRateLimit(ip)) {
    return { statusCode: 429, headers, body: JSON.stringify({ error: 'Too many requests. Please wait a minute.' }) };
  }

  try {
    const body = JSON.parse(event.body || '{}');
    const { text, language, imageUrl } = body;

    if (!text || typeof text !== 'string' || text.trim().length < 10) {
      return { statusCode: 400, headers, body: JSON.stringify({ error: 'Please provide at least 10 characters of text to analyze.' }) };
    }

    const sanitizedText = sanitizeInput(text);
    const lang = sanitizeInput(language || 'english');

    // Run Groq, Claude, and NewsAPI in PARALLEL
    const [groqResult, claudeResult, newsResult] = await Promise.allSettled([
      analyzeWithGroq(sanitizedText, lang),
      analyzeWithClaude(sanitizedText, lang),
      crossReferenceNews(sanitizedText)
    ]);

    const groqData = groqResult.status === 'fulfilled' ? groqResult.value : null;
    const claudeData = claudeResult.status === 'fulfilled' ? claudeResult.value : null;
    const newsData = newsResult.status === 'fulfilled' ? newsResult.value : { articles: [], totalResults: 0 };

    if (!groqData && !claudeData) {
      return {
        statusCode: 503, headers,
        body: JSON.stringify({
          error: 'Both AI models failed to respond. Please try again later.',
          details: {
            groq: groqResult.reason?.message || 'Unknown error',
            claude: claudeResult.reason?.message || 'Unknown error'
          }
        })
      };
    }

    const combined = combineResults(groqData, claudeData, newsData);
    combined.timestamp = new Date().toISOString();
    combined.inputLength = sanitizedText.length;
    combined.language = lang;

    return { statusCode: 200, headers, body: JSON.stringify(combined) };

  } catch (error) {
    return { statusCode: 500, headers, body: JSON.stringify({ error: 'Internal server error.', details: error.message }) };
  }
};
