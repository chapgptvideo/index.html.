// worker.js - CreaListo Cloudflare Worker para fal.ai

const ALLOWED_ORIGINS = ["*"]; // O limita a tu dominio exacto de CreaListo si prefieres

function getCorsHeaders(request) {
  const origin = request.headers.get("Origin") || "*";
  return {
    "Access-Control-Allow-Origin": origin,
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Authorization",
  };
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const corsHeaders = getCorsHeaders(request);

    // Responder a solicitudes pre-flight CORS (OPTIONS)
    if (request.method === "OPTIONS") {
      return new Response(null, { headers: corsHeaders });
    }

    try {
      // 1. Endpoint para enviar generación de video (Texto a Video o Imagen a Video)
      if (url.pathname === "/api/generate-video" && request.method === "POST") {
        const body = await request.json();
        const { prompt, imageUrl, model = "minimax/h3-max/text-to-video" } = body;

        if (!prompt) {
          return new Response(JSON.stringify({ error: "El prompt es obligatorio" }), {
            status: 400,
            headers: { ...corsHeaders, "Content-Type": "application/json" },
          });
        }

        // Construir input según si incluye imagen o solo texto
        let inputPayload = { prompt };
        let selectedModel = model;

        if (imageUrl) {
          // Si hay imagen, usamos el endpoint de imagen a video (ej. LTX o Minimax compatible)
          inputPayload.image_url = imageUrl;
          selectedModel = "minimax/h3-max/reference-to-video"; 
        }

        // Enviar solicitud a la cola asíncrona de fal.ai
        const falRes = await fetch(`https://queue.fal.run/${selectedModel}`, {
          method: "POST",
          headers: {
            "Authorization": `Key ${env.FAL_KEY}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify(inputPayload),
        });

        const falData = await falRes.json();

        if (!falRes.ok) {
          return new Response(JSON.stringify({ error: "Error en fal.ai", details: falData }), {
            status: falRes.status,
            headers: { ...corsHeaders, "Content-Type": "application/json" },
          });
        }

        // Retorna el request_id y la URL de estado inicial al frontend
        return new Response(JSON.stringify(falData), {
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }

      // 2. Endpoint para consultar estado o recuperar el resultado del MP4
      if (url.pathname === "/api/check-video" && request.method === "POST") {
        const body = await request.json();
        const { requestId, model = "minimax/h3-max/text-to-video" } = body;

        if (!requestId) {
          return new Response(JSON.stringify({ error: "requestId es obligatorio" }), {
            status: 400,
            headers: { ...corsHeaders, "Content-Type": "application/json" },
          });
        }

        // Consultar estado en la cola de fal.ai
        const statusRes = await fetch(`https://queue.fal.run/${model}/requests/${requestId}`, {
          method: "GET",
          headers: {
            "Authorization": `Key ${env.FAL_KEY}`,
          },
        });

        const statusData = await statusRes.json();

        return new Response(JSON.stringify(statusData), {
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }

      return new Response(JSON.stringify({ error: "Endpoint no encontrado" }), {
        status: 404,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });

    } catch (err) {
      return new Response(JSON.stringify({ error: "Error interno del servidor", details: err.message }), {
        status: 500,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }
  },
};
