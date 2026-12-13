/**
 * Client Gemini unifié pour Sport Hub (`shared/aiCoach.js`, Lot 0).
 * - Transmet exclusivement la clé API via l'en-tête HTTP `x-goog-api-key` (jamais dans l'URL).
 * - Résout automatiquement la clé et le modèle actif via `shared/vault.js`.
 * - Supporte les réponses JSON structurées (`responseMimeType: "application/json"`, `responseSchema`)
 *   avec validation stricte anti-prototype-pollution et vérification de schéma.
 */

import { safeJsonParse } from "./dom.js";
import {
  DEFAULT_VAULT,
  getFallbackGeminiModels,
  loadVault,
  selectPreferredGeminiModel,
} from "./vault.js";

export const GEMINI_API_BASE_URL =
  "https://generativelanguage.googleapis.com/v1beta/models";
export const DEFAULT_COACH_TIMEOUT_MS = 30_000;

function sanitizeModelId(modelId) {
  const cleaned = String(modelId ?? "")
    .trim()
    .replace(/^models\//, "");
  if (!cleaned || cleaned === "auto") {
    return DEFAULT_VAULT.LLM_MODEL;
  }
  if (!/^[a-zA-Z0-9._-]+$/.test(cleaned)) {
    throw new Error(`Identifiant de modèle Gemini invalide : ${cleaned}`);
  }
  return cleaned;
}

/**
 * Extrait le bloc texte principal d'une réponse REST `generateContent` Gemini.
 * @param {unknown} apiResponse
 * @returns {string}
 */
export function extractGeminiCandidateText(apiResponse) {
  if (!apiResponse || typeof apiResponse !== "object") {
    throw new Error("Réponse API Gemini vide ou malformée.");
  }
  const candidates = /** @type {any} */ (apiResponse).candidates;
  if (!Array.isArray(candidates) || candidates.length === 0) {
    throw new Error("Aucun candidat retourné par Gemini.");
  }
  const parts = candidates[0]?.content?.parts;
  if (!Array.isArray(parts) || parts.length === 0) {
    throw new Error("Contenu candidat Gemini vide.");
  }
  const text = parts
    .map((p) => (p && typeof p.text === "string" ? p.text : ""))
    .join("")
    .trim();
  if (!text) {
    throw new Error("Texte candidat Gemini vide.");
  }
  return text;
}

/**
 * Valide récursivement une valeur par rapport à un sous-ensemble déclaratif de JSON Schema Gemini
 * (`type`: `"OBJECT"|"ARRAY"|"STRING"|"NUMBER"|"INTEGER"|"BOOLEAN"` ou minuscules, `required`, `properties`, `items`).
 * @param {unknown} data
 * @param {Record<string, unknown> | null | undefined} schema
 * @param {string} [path="$"]
 */
export function validateAgainstResponseSchema(data, schema, path = "$") {
  if (!schema || typeof schema !== "object") return true;

  const rawType = typeof schema.type === "string" ? schema.type.toUpperCase() : "";
  if (rawType === "OBJECT") {
    if (!data || typeof data !== "object" || Array.isArray(data)) {
      throw new Error(`Schéma IA invalide à ${path} : objet attendu.`);
    }
    const obj = /** @type {Record<string, unknown>} */ (data);
    if (Array.isArray(schema.required)) {
      for (const reqKey of schema.required) {
        if (typeof reqKey === "string" && !(reqKey in obj)) {
          throw new Error(`Champ requis manquant dans la réponse IA : ${path}.${reqKey}`);
        }
      }
    }
    if (schema.properties && typeof schema.properties === "object") {
      for (const [propKey, propSchema] of Object.entries(schema.properties)) {
        if (propKey in obj && obj[propKey] !== undefined && obj[propKey] !== null) {
          validateAgainstResponseSchema(
            obj[propKey],
            /** @type {Record<string, unknown>} */ (propSchema),
            `${path}.${propKey}`
          );
        }
      }
    }
    return true;
  }

  if (rawType === "ARRAY") {
    if (!Array.isArray(data)) {
      throw new Error(`Schéma IA invalide à ${path} : tableau attendu.`);
    }
    if (schema.items && typeof schema.items === "object") {
      for (let i = 0; i < data.length; i += 1) {
        validateAgainstResponseSchema(
          data[i],
          /** @type {Record<string, unknown>} */ (schema.items),
          `${path}[${i}]`
        );
      }
    }
    return true;
  }

  if (rawType === "STRING" && typeof data !== "string") {
    throw new Error(`Schéma IA invalide à ${path} : chaîne attendue.`);
  }
  if ((rawType === "NUMBER" || rawType === "INTEGER") && (typeof data !== "number" || !Number.isFinite(data))) {
    throw new Error(`Schéma IA invalide à ${path} : nombre fini attendu.`);
  }
  if (rawType === "BOOLEAN" && typeof data !== "boolean") {
    throw new Error(`Schéma IA invalide à ${path} : booléen attendu.`);
  }

  return true;
}

/**
 * Exécute un appel Gemini centralisé (JSON structuré par défaut, ou texte libre).
 *
 * @param {object} options
 * @param {string} options.prompt Instruction utilisateur principale.
 * @param {string} [options.systemInstruction=""] Instruction système de cadrage.
 * @param {Record<string, unknown> | null} [options.contextMetrics=null] Contexte déterministe optionnel (`context_metrics.json`).
 * @param {string} [options.model=""] Modèle forcé (sinon lu depuis `shared/vault.js`).
 * @param {string} [options.responseMimeType="application/json"] Type MIME attendu (`"application/json"` ou `"text/plain"`).
 * @param {Record<string, unknown> | null} [options.responseSchema=null] Schéma JSON déclaratif validé côté API et côté client.
 * @param {(parsed: unknown) => boolean} [options.validator] Fonction de validation personnalisée optionnelle.
 * @param {number} [options.temperature=0.2] Température de génération.
 * @param {number} [options.timeoutMs=30000] Timeout réseau en ms.
 * @param {Storage | null} [options.storageImpl=null] Implémentation storage injectable pour les tests.
 * @param {typeof globalThis.fetch} [options.fetchImpl=globalThis.fetch] Implémentation `fetch` injectable pour les tests.
 */
export async function requestAiCoach({
  prompt,
  systemInstruction = "",
  contextMetrics = null,
  model = "",
  responseMimeType = "application/json",
  responseSchema = null,
  validator = null,
  temperature = 0.2,
  timeoutMs = DEFAULT_COACH_TIMEOUT_MS,
  storageImpl = null,
  fetchImpl = globalThis.fetch,
} = {}) {
  if (typeof prompt !== "string" || !prompt.trim()) {
    throw new Error("Le prompt envoyé au Coach IA ne peut pas être vide.");
  }
  if (typeof fetchImpl !== "function") {
    throw new Error("Implémentation fetch indisponible pour requestAiCoach.");
  }

  const vault = loadVault(storageImpl);
  const apiKey = String(vault.GEMINI_API_KEY ?? "").trim();
  if (!apiKey) {
    throw new Error("Clé API Gemini absente du coffre-fort (GLOBAL_ATHLETE_VAULT_V1).");
  }

  const preferredFromVault = selectPreferredGeminiModel(
    getFallbackGeminiModels(),
    String(vault.LLM_MODEL ?? "")
  );
  const resolvedModel = sanitizeModelId(model || preferredFromVault);
  const url = `${GEMINI_API_BASE_URL}/${encodeURIComponent(resolvedModel)}:generateContent`;

  const userParts = [];
  if (contextMetrics && typeof contextMetrics === "object") {
    userParts.push({
      text: `[CONTEXTE_DETERMINISTE_VERIFIE]\n${JSON.stringify(contextMetrics)}`,
    });
  }
  userParts.push({ text: prompt.trim() });

  /** @type {Record<string, unknown>} */
  const generationConfig = {
    temperature: Number.isFinite(temperature) ? temperature : 0.2,
  };
  if (responseMimeType) {
    generationConfig.responseMimeType = responseMimeType;
  }
  if (responseSchema && responseMimeType === "application/json") {
    generationConfig.responseSchema = responseSchema;
  }

  /** @type {Record<string, unknown>} */
  const requestBody = {
    contents: [{ role: "user", parts: userParts }],
    generationConfig,
  };
  if (typeof systemInstruction === "string" && systemInstruction.trim()) {
    requestBody.systemInstruction = {
      parts: [{ text: systemInstruction.trim() }],
    };
  }

  const controller = new AbortController();
  const effectiveTimeout = Math.max(100, Number(timeoutMs) || DEFAULT_COACH_TIMEOUT_MS);
  const timer = setTimeout(() => controller.abort(), effectiveTimeout);

  let response;
  try {
    response = await fetchImpl(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-goog-api-key": apiKey,
      },
      body: JSON.stringify(requestBody),
      signal: controller.signal,
    });
  } catch (err) {
    if (err && typeof err === "object" && /** @type {any} */ (err).name === "AbortError") {
      throw new Error(`Délai dépassé lors de l'appel Gemini (${effectiveTimeout} ms).`);
    }
    throw new Error("Échec réseau lors de la connexion à l'API Gemini.");
  } finally {
    clearTimeout(timer);
  }

  if (!response.ok) {
    throw new Error(`Erreur API Gemini (HTTP ${response.status}) sur ${resolvedModel}.`);
  }

  const rawPayload = await response.json();
  const rawText = extractGeminiCandidateText(rawPayload);

  if (responseMimeType === "application/json") {
    const cleanedJson = rawText
      .replace(/^```(?:json)?\s*/i, "")
      .replace(/\s*```$/i, "")
      .trim();
    const data = safeJsonParse(cleanedJson);
    if (responseSchema) {
      validateAgainstResponseSchema(data, responseSchema);
    }
    if (typeof validator === "function" && !validator(data)) {
      throw new Error("La réponse JSON Gemini n'a pas satisfait le validateur métier.");
    }
    return {
      model: resolvedModel,
      rawText,
      data,
    };
  }

  return {
    model: resolvedModel,
    rawText,
    data: null,
  };
}
