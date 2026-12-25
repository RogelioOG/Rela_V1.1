// Extracts supplier bill fields from a support document URL.
// Pure text heuristics — no external AI service required.
const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Client-Info, Apikey',
};

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') {
    return new Response(null, { status: 200, headers: corsHeaders });
  }

  try {
    const { url } = await req.json();
    if (!url || typeof url !== 'string') {
      return new Response(JSON.stringify({ error: 'Falta la ruta del soporte (url).' }), {
        status: 400,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    const parsed = new URL(url);
    if (!['http:', 'https:'].includes(parsed.protocol)) {
      throw new Error('Protocolo no permitido');
    }

    const res = await fetch(parsed.toString());
    if (!res.ok) {
      return new Response(JSON.stringify({ error: `No se pudo descargar el soporte (${res.status}).` }), {
        status: 502,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    // Extract readable text: PDFs via crude stream scan, plain text/HTML directly.
    const buf = await res.arrayBuffer();
    const bytes = new Uint8Array(buf);
    let text = '';
    if (bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46) {
      // PDF: pull text chunks between BT/ET markers and unescape them.
      const latin = new TextDecoder('latin1').decode(bytes);
      const chunks = [...latin.matchAll(/\((?:\\.|[^\\()])*\)/g)].map(m =>
        m[0].slice(1, -1).replace(/\\([()\\])/g, '$1')
      );
      text = chunks.join(' ');
    } else {
      text = new TextDecoder('utf-8', { fatal: false }).decode(bytes);
    }

    if (!text.trim()) {
      return new Response(JSON.stringify({ error: 'El soporte no contiene texto extraíble (posible escaneo de imagen).' }), {
        status: 422,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    const money = (s: string) => {
      const v = parseFloat(s.replace(/[^\d.,]/g, '').replace(/\.(?=\d{3}\b)/g, '').replace(',', '.'));
      return Number.isFinite(v) ? v : undefined;
    };
    const find = (re: RegExp) => {
      const m = text.match(re);
      return m ? m[1] : undefined;
    };

    const total = money(find(/total\s*a?\s*pagar[:\s$]*([\d.,]+)/i) || '') ?? money(find(/total[:\s$]*([\d.,]+)/i) || '');
    const vat = money(find(/iva[:\s$]*([\d.,]+)/i) || '');
    const base =
      money(find(/base\s*(?:gravable|gravada)?[:\s$]*([\d.,]+)/i) || '') ?? (total != null && vat != null ? total - vat : undefined);
    const withholdingPctRaw = find(/rete\w*\.?\s*fuente\s*\(?\s*([\d.,]+)\s*%\s*\)?/i);
    const withholdingPct = withholdingPctRaw ? parseFloat(withholdingPctRaw.replace(',', '.')) : undefined;

    // Colombian date formats: DD/MM/YYYY or YYYY-MM-DD
    let billDate: string | undefined;
    const dmy = text.match(/(\d{1,2})[/-](\d{1,2})[/-](\d{4})/);
    const iso = text.match(/(\d{4})-(\d{2})-(\d{2})/);
    if (dmy) {
      const [, dd, mm, yyyy] = dmy;
      billDate = `${yyyy}-${mm.padStart(2, '0')}-${dd.padStart(2, '0')}`;
    } else if (iso) {
      billDate = iso[0];
    }

    const billNumber = find(/(?:factura|fv|n[°º.]*|no\.?)\s*:?\s*([A-Z0-9][A-Z0-9-]{3,24})/i);

    return new Response(
      JSON.stringify({
        bill_number: billNumber || undefined,
        bill_date: billDate,
        base_amount: base,
        vat_amount: vat,
        withholding_pct: withholdingPct,
        supplier_name: find(/proveedor\s*:?\s*([A-Za-z0-9ÁÉÍÓÚÑ& .\-]{3,60})/i),
        raw_excerpt: text.slice(0, 1200),
      }),
      { headers: { ...corsHeaders, 'Content-Type': 'application/json' } },
    );
  } catch (e) {
    return new Response(JSON.stringify({ error: e instanceof Error ? e.message : 'Error inesperado al procesar el soporte.' }), {
      status: 500,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
  }
});
