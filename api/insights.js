/**
 * AI Insights backend — Vercel serverless function.
 *
 * POST /api/insights
 * Body: { fields: {dimensions:[], metrics:[]}, rows: [[...]], focus, context, dateInfo }
 * Returns: { insight: "..." }
 *
 * Env required: GROQ_API_KEY (free tier: console.groq.com)
 * Optional: AVI_MODEL (default llama-3.3-70b-versatile), AVI_MAX_ROWS, AVI_ALLOWED_ORIGIN
 */

const MAX_ROWS = parseInt(process.env.AVI_MAX_ROWS || '300', 10);
const MAX_BODY_CHARS = 120000;
const MODEL = process.env.AVI_MODEL || 'llama-3.3-70b-versatile';

const FOCUS_HINTS = {
  general: 'Provide a general performance analysis.',
  paid_media:
    'Focus on paid media performance: spend efficiency, CPA/ROAS movement, channel and campaign drivers, and budget reallocation opportunities.',
  seo: 'Focus on organic search performance: traffic and ranking movement, winning and losing pages or queries, and content opportunities.',
  geo: 'Focus on AI/answer-engine visibility (GEO): AI referral traffic, which AI platforms send visits, trends versus other channels, and how to grow AI citations.',
  ecommerce:
    'Focus on e-commerce performance: revenue, conversion rate, AOV movement, product and channel drivers, and funnel leaks.',
};

function setCors(res) {
  res.setHeader('Access-Control-Allow-Origin', process.env.AVI_ALLOWED_ORIGIN || '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
}

function toTable(fields, rows) {
  const header = [...(fields.dimensions || []), ...(fields.metrics || [])];
  const lines = [header.join(' | ')];
  rows.forEach((row) => {
    lines.push(row.map((cell) => String(cell ?? '')).join(' | '));
  });
  return lines.join('\n');
}

export default async function handler(req, res) {
  setCors(res);

  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method !== 'POST') return res.status(405).json({ error: 'POST only' });

  try {
    const body = req.body || {};
    const fields = body.fields || {};
    let rows = Array.isArray(body.rows) ? body.rows.slice(0, MAX_ROWS) : [];

    if (!rows.length || !(fields.dimensions || []).length) {
      return res.status(400).json({ error: 'fields and rows required' });
    }

    let table = toTable(fields, rows);
    if (table.length > MAX_BODY_CHARS) {
      // Trim rows until the table fits the budget.
      while (rows.length > 10 && table.length > MAX_BODY_CHARS) {
        rows = rows.slice(0, Math.floor(rows.length * 0.7));
        table = toTable(fields, rows);
      }
    }

    const focusHint = FOCUS_HINTS[body.focus] || FOCUS_HINTS.general;
    const context = String(body.context || '').slice(0, 1500);

    const prompt = [
      `You are a senior marketing analyst writing a short insight box on a live dashboard. Today is ${body.dateInfo || 'unknown'}.`,
      focusHint,
      context ? `Additional context from the report owner: ${context}` : '',
      'Data (first row is the header; dimensions first, then metrics):',
      '```',
      table,
      '```',
      'Write the analysis for a business reader:',
      '- Open with the single most important takeaway in one bold sentence (wrap it in **).',
      '- Then 3-5 short bullet points: notable movements, drivers, anomalies, and one recommended action.',
      '- Use concrete numbers from the data. Never invent figures. If the data is too thin to conclude something, say so.',
      '- No preamble, no headers, no sign-off. Maximum 130 words.',
    ]
      .filter(Boolean)
      .join('\n\n');

    const apiRes = await fetch('https://api.groq.com/openai/v1/chat/completions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${process.env.GROQ_API_KEY}`,
      },
      body: JSON.stringify({
        model: MODEL,
        max_tokens: 500,
        temperature: 0.2,
        messages: [{ role: 'user', content: prompt }],
      }),
    });

    if (!apiRes.ok) {
      const detail = await apiRes.text();
      console.error('Groq API error', apiRes.status, detail.slice(0, 300));
      return res.status(502).json({ error: 'AI backend unavailable' });
    }

    const data = await apiRes.json();
    const insight = String(
      (data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content) || ''
    ).trim();

    if (!insight) return res.status(502).json({ error: 'Empty AI response' });

    return res.status(200).json({ insight, rowsAnalyzed: rows.length });
  } catch (err) {
    console.error('insights error', err);
    return res.status(500).json({ error: 'Internal error' });
  }
}
