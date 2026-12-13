/**
 * Utilitaires DOM déclaratifs et parsing JSON sécurisé (100 % Vanilla ESM).
 * Invariants de sécurité :
 * - Zéro `innerHTML`, zéro `outerHTML`, zéro `insertAdjacentHTML`.
 * - Rejet strict de tout gestionnaire d'événement inline sous forme de chaîne (`onclick="..."`).
 * - Nettoyage UTF-8 BOM (`\uFEFF`) et défense récursive anti-prototype-pollution.
 */

const FORBIDDEN_JSON_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const MAX_JSON_DEPTH = 64;
const BOOLEAN_DOM_PROPS = new Set([
  "disabled",
  "hidden",
  "checked",
  "selected",
  "readOnly",
  "required",
  "multiple",
  "open",
]);

/**
 * Supprime un éventuel marqueur UTF-8 BOM (`\uFEFF`) en début de chaîne.
 * @param {unknown} text
 * @returns {string}
 */
export function stripBom(text) {
  if (typeof text !== "string") {
    return "";
  }
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

/**
 * Clone et valide récursivement une valeur JSON décodée en rejetant
 * `__proto__`, `constructor` et `prototype`.
 * @template T
 * @param {T} value
 * @param {number} [depth=0]
 * @param {string} [path="$"]
 * @returns {T}
 */
export function cloneSafeJsonValue(value, depth = 0, path = "$") {
  if (depth > MAX_JSON_DEPTH) {
    throw new Error(`Profondeur JSON excessive à ${path}.`);
  }
  if (value === null || typeof value !== "object") {
    return value;
  }
  if (Array.isArray(value)) {
    return /** @type {T} */ (
      value.map((item, idx) => cloneSafeJsonValue(item, depth + 1, `${path}[${idx}]`))
    );
  }
  const clean = {};
  for (const key of Object.getOwnPropertyNames(value)) {
    if (FORBIDDEN_JSON_KEYS.has(key)) {
      throw new Error(`Clé interdite détectée dans le JSON (${key} à ${path}).`);
    }
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor || !descriptor.enumerable) continue;
    Object.defineProperty(clean, key, {
      value: cloneSafeJsonValue(
        /** @type {Record<string, unknown>} */ (value)[key],
        depth + 1,
        `${path}.${key}`
      ),
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
  return /** @type {T} */ (clean);
}

/**
 * Parse une chaîne JSON après retrait du BOM UTF-8 et validation anti-prototype-pollution.
 * - Si une clé interdite (`__proto__`, `constructor`, `prototype`) est détectée :
 *   lève systématiquement une erreur (ou retourne `fallback` uniquement si `fallback` est fourni
 *   ET `throwOnForbidden` vaut explicitement `false`, par défaut `true` pour ne jamais masquer une attaque).
 * - Si la syntaxe JSON est invalide : retourne `fallback` s'il est fourni (`!== undefined`), sinon propage l'erreur.
 *
 * @template T
 * @param {string} text
 * @param {T} [fallback]
 * @param {{ throwOnForbidden?: boolean }} [options]
 * @returns {T}
 */
export function safeJsonParse(text, fallback = undefined, options = {}) {
  const throwOnForbidden = options?.throwOnForbidden !== false;
  if (typeof text !== "string") {
    if (fallback !== undefined) return fallback;
    throw new TypeError("safeJsonParse attend une chaîne de caractères.");
  }
  const cleaned = stripBom(text).trim();
  if (!cleaned) {
    if (fallback !== undefined) return fallback;
    throw new SyntaxError("Chaîne JSON vide.");
  }

  let parsed;
  try {
    parsed = JSON.parse(cleaned);
  } catch (err) {
    if (fallback !== undefined) return fallback;
    throw err;
  }

  try {
    return cloneSafeJsonValue(parsed);
  } catch (err) {
    if (!throwOnForbidden && fallback !== undefined) {
      return fallback;
    }
    throw err;
  }
}

/**
 * Crée un mini-document DOM en mémoire pour les tests unitaires Node.js hors navigateur.
 * Garantit le même comportement structurel (`tagName`, `attributes`, `dataset`, `children`, `textContent`).
 */
export function createMinimalDocument() {
  class MiniTextNode {
    /** @param {string} data */
    constructor(data) {
      this.nodeType = 3;
      this.data = String(data);
      this.parentNode = null;
    }
    get textContent() {
      return this.data;
    }
    set textContent(v) {
      this.data = String(v ?? "");
    }
  }

  class MiniElement {
    /** @param {string} tagName */
    constructor(tagName) {
      this.nodeType = 1;
      this.tagName = String(tagName).toUpperCase();
      /** @type {Map<string, string>} */
      this._attrs = new Map();
      /** @type {Record<string, string>} */
      this.dataset = {};
      /** @type {Record<string, string>} */
      this.style = {};
      /** @type {Map<string, Array<Function>>} */
      this._listeners = new Map();
      /** @type {Array<MiniElement | MiniTextNode>} */
      this.childNodes = [];
      this.className = "";
      this.id = "";
      this.parentNode = null;
    }
    get firstChild() {
      return this.childNodes[0] ?? null;
    }
    get children() {
      return this.childNodes.filter((n) => n.nodeType === 1);
    }
    get textContent() {
      return this.childNodes.map((n) => n.textContent).join("");
    }
    set textContent(val) {
      this.childNodes = [];
      const str = String(val ?? "");
      if (str.length > 0) {
        this.appendChild(new MiniTextNode(str));
      }
    }
    appendChild(node) {
      if (node.parentNode && typeof node.parentNode.removeChild === "function") {
        node.parentNode.removeChild(node);
      }
      node.parentNode = this;
      this.childNodes.push(node);
      return node;
    }
    removeChild(node) {
      const idx = this.childNodes.indexOf(node);
      if (idx === -1) {
        throw new Error("Le nœud à supprimer n'est pas un enfant de cet élément.");
      }
      this.childNodes.splice(idx, 1);
      node.parentNode = null;
      return node;
    }
    setAttribute(name, value) {
      const strVal = String(value);
      this._attrs.set(name, strVal);
      if (name === "id") this.id = strVal;
      if (name === "class") this.className = strVal;
      if (name.startsWith("data-")) {
        const camel = name
          .slice(5)
          .replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
        this.dataset[camel] = strVal;
      }
    }
    getAttribute(name) {
      return this._attrs.has(name) ? this._attrs.get(name) ?? null : null;
    }
    hasAttribute(name) {
      return this._attrs.has(name);
    }
    removeAttribute(name) {
      this._attrs.delete(name);
    }
    addEventListener(type, listener) {
      if (typeof listener !== "function") return;
      const list = this._listeners.get(type) ?? [];
      list.push(listener);
      this._listeners.set(type, list);
    }
    dispatchEvent(event) {
      const type = typeof event === "string" ? event : event?.type;
      const list = this._listeners.get(type) ?? [];
      for (const fn of list) {
        fn.call(this, typeof event === "string" ? { type, currentTarget: this } : event);
      }
      return true;
    }
  }

  return {
    createElement: (tag) => new MiniElement(tag),
    createTextNode: (text) => new MiniTextNode(text),
  };
}

let fallbackDoc = null;

function resolveDocument(explicitDoc = null) {
  if (explicitDoc && typeof explicitDoc.createElement === "function") {
    return explicitDoc;
  }
  if (typeof globalThis !== "undefined" && globalThis.document?.createElement) {
    return globalThis.document;
  }
  if (!fallbackDoc) {
    fallbackDoc = createMinimalDocument();
  }
  return fallbackDoc;
}

/**
 * Vide tous les enfants d'un élément DOM sans utiliser `innerHTML = ""`.
 * @template { { firstChild: unknown, removeChild: (n: unknown) => unknown } } T
 * @param {T | null | undefined} el
 * @returns {T | null | undefined}
 */
export function clearEl(el) {
  if (!el) return el;
  while (el.firstChild) {
    el.removeChild(el.firstChild);
  }
  return el;
}

function appendChildSafe(doc, parent, child) {
  if (child === null || child === undefined || child === false) {
    return;
  }
  if (Array.isArray(child)) {
    for (const item of child) {
      appendChildSafe(doc, parent, item);
    }
    return;
  }
  if (typeof child === "object" && typeof child.nodeType === "number") {
    parent.appendChild(child);
    return;
  }
  parent.appendChild(doc.createTextNode(String(child)));
}

/**
 * Construit un élément DOM de manière déclarative et sûre contre toute injection XSS.
 * Les chaînes passées en enfants sont systématiquement insérées comme `TextNode`.
 * Les attributs `on*` n'acceptent que des fonctions JS (attachées via `addEventListener`).
 *
 * @param {string} tag Nom de balise HTML valide (`div`, `button`, `span`, etc.).
 * @param {Record<string, unknown> | null} [attrs=null] Attributs, `dataset`, `style`, `className` ou listeners `onClick`.
 * @param {...unknown} children Enfants (chaînes, nombres, nœuds DOM ou tableaux imbriqués).
 */
export function h(tag, attrs = null, ...children) {
  if (typeof tag !== "string" || !/^[a-zA-Z][a-zA-Z0-9-]*$/.test(tag)) {
    throw new Error(`Nom de balise DOM invalide : ${String(tag)}`);
  }
  const doc = resolveDocument(attrs && typeof attrs === "object" ? /** @type {any} */ (attrs).__doc : null);
  const el = doc.createElement(tag);

  if (attrs && typeof attrs === "object") {
    for (const [key, rawVal] of Object.entries(attrs)) {
      if (key === "__doc" || rawVal === undefined || rawVal === null) continue;

      if (key === "class" || key === "className") {
        const cls = Array.isArray(rawVal)
          ? rawVal.filter(Boolean).join(" ")
          : String(rawVal);
        if (cls) {
          el.setAttribute("class", cls);
          el.className = cls;
        }
        continue;
      }

      if (key === "textContent" || key === "text") {
        el.textContent = String(rawVal);
        continue;
      }

      if (key === "dataset" && typeof rawVal === "object" && !Array.isArray(rawVal)) {
        for (const [dKey, dVal] of Object.entries(rawVal)) {
          if (dVal === undefined || dVal === null) continue;
          if (!/^[a-zA-Z0-9_-]+$/.test(dKey)) {
            throw new Error(`Clé dataset invalide : ${dKey}`);
          }
          const kebab = dKey.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`);
          el.setAttribute(`data-${kebab}`, String(dVal));
          if (el.dataset) {
            el.dataset[dKey] = String(dVal);
          }
        }
        continue;
      }

      if (key === "style" && typeof rawVal === "object" && !Array.isArray(rawVal)) {
        for (const [sKey, sVal] of Object.entries(rawVal)) {
          if (sVal !== undefined && sVal !== null && el.style) {
            el.style[sKey] = String(sVal);
          }
        }
        continue;
      }

      if (/^on[a-zA-Z]+$/.test(key)) {
        if (typeof rawVal !== "function") {
          throw new Error(
            `Gestionnaire d'événement inline non-fonction interdit (${key}). Utilisez une fonction avec addEventListener.`
          );
        }
        const eventName = key.slice(2).toLowerCase();
        el.addEventListener(eventName, rawVal);
        continue;
      }

      if (BOOLEAN_DOM_PROPS.has(key)) {
        const boolVal = Boolean(rawVal);
        el[key] = boolVal;
        if (boolVal) {
          el.setAttribute(key.toLowerCase(), "");
        } else {
          el.removeAttribute(key.toLowerCase());
        }
        continue;
      }

      if (key === "value" && "value" in el) {
        el.value = String(rawVal);
        el.setAttribute("value", String(rawVal));
        continue;
      }

      el.setAttribute(key, String(rawVal));
    }
  }

  for (const child of children) {
    appendChildSafe(doc, el, child);
  }

  return el;
}
