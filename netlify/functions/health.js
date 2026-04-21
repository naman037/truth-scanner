// Health check function for Netlify
exports.handler = async (event, context) => {
  return {
    statusCode: 200,
    headers: {
      'Access-Control-Allow-Origin': '*',
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      status: 'online',
      version: '1.0.0',
      platform: 'netlify',
      services: {
        groq: !!process.env.GROQ_API_KEY,
        anthropic: !!process.env.ANTHROPIC_API_KEY,
        newsapi: !!process.env.NEWS_API_KEY
      },
      timestamp: new Date().toISOString()
    })
  };
};
