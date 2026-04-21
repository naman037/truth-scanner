# 🛡️ TRUTH SCANNER v1.0

> AI-Powered Fake News Detection System — Futuristic Sci-Fi Terminal Interface

TRUTH SCANNER uses **dual AI engines** (Groq LLaMA 3.3 70B + Anthropic Claude Haiku) running in parallel to analyze news articles, headlines, URLs, and WhatsApp forwards for misinformation. It cross-references results with live news sources via NewsAPI, extracts individual claims, detects political bias, and checks source credibility.

---

## ✨ Features

- 🔍 **Dual AI Analysis** — Groq + Claude analyze in parallel; disagreements force UNVERIFIED verdict
- 📰 **Live News Cross-Reference** — NewsAPI checks if real sources cover the same story
- ✅ **Claim-by-Claim Extraction** — 3-5 factual claims extracted and individually verified
- 📊 **Bias Detection** — Political leaning meter (LEFT ← NEUTRAL → RIGHT)
- 🏷️ **Source Credibility** — 50+ trusted & 20+ unreliable domains checked
- 🌐 **8 Regional Languages** — English, Hindi, Tamil, Telugu, Bengali, Marathi, Gujarati, Rajasthani
- 📜 **Analysis History** — Last 10 analyses stored in localStorage with Chart.js pie chart
- 📥 **Downloadable Report** — PNG report card via html2canvas
- 🖼️ **Image Reverse Search** — Google reverse image search integration
- 🔒 **Secure** — API keys never reach the frontend; rate-limited to 10 req/min

---

## 🚀 Quick Setup

### 1. Clone / Download

```bash
cd "major project"
```

### 2. Install Dependencies

```bash
npm install
```

### 3. Get Your Free API Keys

| Service | URL | Cost |
|---------|-----|------|
| **Groq** | [console.groq.com](https://console.groq.com) | Free, no card needed |
| **Anthropic** | [console.anthropic.com](https://console.anthropic.com) | Free $5 credits |
| **NewsAPI** | [newsapi.org](https://newsapi.org) | Free, 100 req/day |

### 4. Configure Environment

```bash
# Copy the example env file
cp .env.example .env

# Edit .env and paste your keys
GROQ_API_KEY=gsk_xxxxxxxxxxxxx
ANTHROPIC_API_KEY=sk-ant-xxxxxxxxxxxxx
NEWS_API_KEY=xxxxxxxxxxxxxxxx
```

### 5. Start the Server

```bash
node server.js
```

### 6. Open in Browser

```
http://localhost:3000
```

---

## 📁 File Structure

```
major project/
├── index.html        # Complete frontend (HTML + CSS + JS)
├── server.js         # Express backend with all API routes
├── package.json      # Node.js dependencies
├── .env.example      # API key template
├── .env              # Your actual API keys (create this)
└── README.md         # This file
```

---

## 🔧 API Endpoints

| Method | Endpoint | Description |
|--------|----------|-------------|
| `POST` | `/api/analyze` | Main analysis engine (Groq + Claude + NewsAPI) |
| `GET`  | `/api/health`  | Server health check |

### POST /api/analyze

**Request Body:**
```json
{
  "text": "Breaking: Scientists discover...",
  "language": "english",
  "imageUrl": ""
}
```

**Response:** Combined AI analysis with verdict, confidence, claims, bias, sources, etc.

---

## ⚠️ Notes

- NewsAPI free tier allows **100 requests/day**
- Rate limit: **10 requests per minute** per IP address
- If one AI model fails, the other's result is still returned
- Verdict is forced to UNVERIFIED if the two AIs disagree
- All API keys are server-side only — never exposed to the browser

---

## 🛡️ Security

- API keys stored in `.env` only
- CORS restricted to localhost
- User input sanitized before API calls
- Rate limiting via `express-rate-limit`
- All errors handled gracefully with try/catch

---

Built with ❤️ using Groq, Anthropic Claude, and NewsAPI
