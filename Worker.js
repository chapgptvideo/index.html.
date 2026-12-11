// CreaListo Cloudflare Worker - API segura para fal.ai
// Requiere FAL_KEY configurada como Secret en Cloudflare Workers.
const MODELS = {
  image: "minimax/h3-image/text-to-image",
  textVideo: "minimax/h3-max/text-to-video",
  imageVideo: "minimax/h3-max/image-to-video"
};

const JSON_HEADERS = {
  "Content-Type": "application/json; charset=utf-8",
  "Cache-Control": "no-store"
};

function json(data, status, cors) {
  return new Response(JSON.stringify(data), {
    status: status || 200,
    headers: { ...JSON_HEADERS, ...(cors || {}) }
  });
}

function corsHeaders(request) {
  const origin = request.headers.get("Origin") || "";
  const allowed = [
    "https://crealisto.crealistoideasdigitales.workers.dev",
    "https://index-html.crealistoideasdigitales.workers.dev",
    "https://crealistoideasdigitales.workers.dev"
  ];
  return {
    "Access-Control-Allow-Origin": allowed.includes(origin) ? origin : (origin ? "null" : "*"),
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
    "Access-Control-Max-Age": "86400",
    "Vary": "Origin"
  };
}

function validModel(model, allowed) {
  return allowed.includes(model);
}

function authHeaders(env, extra) {
  return {
    "Authorization": `Key ${env.FAL_KEY}`,
    ...(extra || {})
  };
}

async function readFal(response) {
  const text = await response.text();
  let data;
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    data = { message: text.slice(0, 1000) };
  }
  return { ok: response.ok, status: response.status, data };
}

async function falPost(model, payload, env) {
  const response = await fetch(`https://queue.fal.run/${model}`, {
    method: "POST",
    headers: authHeaders(env, { "Content-Type": "application/json" }),
    body: JSON.stringify(payload)
  });
  const result = await readFal(response);
  if (!result.ok) {
    throw Object.assign(
      new Error(result.data.detail || result.data.message || "fal.ai rechazó la solicitud"),
      { status: result.status, details: result.data }
    );
  }
  return { ...result.data, model };
}

async function uploadImage(dataUri, env) {
  if (typeof dataUri !== "string" || dataUri.length > 10 * 1024 * 1024) {
    throw new Error("La imagen es inválida o demasiado grande.");
  }
  const match = dataUri.match(/^data:image\/(png|jpeg|jpg|webp);base64,([A-Za-z0-9+/=]+)$/);
  if (!match) {
    throw new Error("Formato de imagen no admitido. Usa PNG, JPG o WEBP.");
  }
  const mime = match[1] === "jpg" ? "jpeg" : match[1];
  const binary = atob(match[2]);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  const response = await fetch("https://storage.fal.ai/upload", {
    method: "POST",
    headers: authHeaders(env, { "Content-Type": `image/${mime}` }),
    body: bytes
  });
  const result = await readFal(response);
  if (!result.ok) {
    throw Object.assign(
      new Error("No se pudo cargar la imagen a fal.ai"),
      { status: result.status, details: result.data }
    );
  }
  const imageUrl = result.data.url || result.data.file_url;
  if (!imageUrl) {
    throw new Error("El servicio de almacenamiento no devolvió una URL de imagen.");
  }
  return imageUrl;
}

async function getQueueEndpoint(path, model, requestId, env) {
  if (!/^[a-zA-Z0-9_-]{5,200}$/.test(requestId || "")) {
    throw new Error("Identificador de solicitud inválido.");
  }
  if (!validModel(model, Object.values(MODELS))) {
    throw new Error("Modelo no permitido.");
  }
  const response = await fetch(
    `https://queue.fal.run/${model}/requests/${encodeURIComponent(requestId)}${path}`,
    { headers: authHeaders(env) }
  );
  const result = await readFal(response);
  if (!result.ok) {
    throw Object.assign(
      new Error(result.data.detail || result.data.message || "No se pudo consultar la solicitud"),
      { status: result.status, details: result.data }
    );
  }
  return result.data;
}

export default {
  async fetch(request, env) {
    const cors = corsHeaders(request);
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: cors });
    }

    const url = new URL(request.url);

    if (url.pathname === "/api/health" && request.method === "GET") {
      return json(
        { ok: true, service: "CreaListo API", falKeyConfigured: Boolean(env.FAL_KEY) },
        200,
        cors
      );
    }

    if (!url.pathname.startsWith("/api/")) {
      return json({ error: "Endpoint no encontrado" }, 404, cors);
    }

    if (!env.FAL_KEY) {
      return json(
        { error: "Falta configurar FAL_KEY como Secret en Cloudflare Worker." },
        503,
        cors
      );
    }

    try {
      if (request.method !== "POST") {
        return json({ error: "Método no permitido" }, 405, cors);
      }

      const body = await request.json();

      if (url.pathname === "/api/generate-image") {
        const prompt = String(body.prompt || "").trim();
        if (!prompt || prompt.length > 2000) {
          return json(
            { error: "El prompt es obligatorio y debe tener máximo 2000 caracteres." },
            400,
            cors
          );
        }
        const imageSize = [
          "square_hd",
          "square",
          "portrait_4_3",
          "portrait_16_9",
          "landscape_4_3",
          "landscape_16_9"
        ].includes(body.image_size)
          ? body.image_size
          : "portrait_16_9";
        const result = await falPost(
          MODELS.image,
          { prompt, image_size: imageSize, num_images: 1, enable_safety_checker: true },
          env
        );
        return json(result, 200, cors);
      }

      if (url.pathname === "/api/generate-video") {
        const prompt = String(body.prompt || "").trim();
        if (!prompt || prompt.length > 2000) {
          return json(
            { error: "El prompt es obligatorio y debe tener máximo 2000 caracteres." },
            400,
            cors
          );
        }
        const hasImage = Boolean(body.image_data);
        const model = hasImage ? MODELS.imageVideo : MODELS.textVideo;
        const duration = [5, 6, 8, 10].includes(Number(body.duration)) ? Number(body.duration) : 6;
        const resolution = ["768P", "1080P"].includes(String(body.resolution).toUpperCase())
          ? String(body.resolution).toUpperCase()
          : "768P";
        const aspectRatio = ["9:16", "16:9", "1:1"].includes(body.aspect_ratio)
          ? body.aspect_ratio
          : "9:16";
        const payload = {
          prompt,
          duration,
          resolution,
          aspect_ratio: aspectRatio,
          prompt_expansion: true,
          enable_safety_checker: true
        };
        if (hasImage) {
          payload.image_url = await uploadImage(body.image_data, env);
        }
        const result = await falPost(model, payload, env);
        return json(result, 200, cors);
      }

      if (url.pathname === "/api/status") {
        const requestId = body.request_id || body.requestId;
        const model = body.model;
        const result = await getQueueEndpoint("/status", model, requestId, env);
        return json(result, 200, cors);
      }

      if (url.pathname === "/api/result") {
        const requestId = body.request_id || body.requestId;
        const model = body.model;
        const result = await getQueueEndpoint("", model, requestId, env);
        return json(result, 200, cors);
      }

      return json({ error: "Endpoint no encontrado" }, 404, cors);
    } catch (error) {
      const status =
        Number(error.status) >= 400 && Number(error.status) < 600
          ? Number(error.status)
          : 500;
      return json(
        {
          error: error.message || "Error interno del servidor",
          details: error.details || undefined
        },
        status,
        cors
      );
    }
  }
};
