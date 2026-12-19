// The sign-in server's own pages. Better Auth runs the OAuth flow and
// sends the browser here with a signed query string; each page sends that
// query back (as oauth_query) so Better Auth can carry on where it left off.
//
//   /sign-in         sign in, or create an account (a new account gets a personal company)
//   /select-company  pick which company this connection is for
//   /consent         allow or deny the AI app
//   /invitations     accept an invitation to another company (opened directly, not by an AI app)
//
// The pages never post a form: a small script calls Better Auth's endpoints with
// fetch() and then goes to the address Better Auth answers with. So a strict
// Content-Security-Policy can't block the trip back to the AI app.

const escapeMap: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
export const escapeHtml = (value: string) => value.replace(/[&<>"']/g, (c) => escapeMap[c] ?? c);

// Shared by every page's script: keep only the signed parameters of the query,
// the same as Better Auth's own browser client does, and post JSON.
const SCRIPT_HELPERS = `
function signedQuery() {
  const params = new URLSearchParams(location.search);
  if (!params.has("sig")) return undefined;
  const names = new Set(params.getAll("ba_param"));
  const out = new URLSearchParams();
  for (const [k, v] of params) if (k === "sig" || k === "ba_param" || names.has(k)) out.append(k, v);
  return out.toString();
}
const say = (text) => { document.getElementById("msg").textContent = text; };
async function post(path, body) {
  const oauth_query = signedQuery();
  const response = await fetch(path, {
    method: "POST",
    credentials: "same-origin",
    headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify(oauth_query ? { ...body, oauth_query } : body),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.message || data.error_description || data.error || "Something went wrong (HTTP " + response.status + ").");
  return data;
}
function follow(data, fallback) {
  if (data && typeof data.url === "string") location.href = data.url;
  else say(fallback);
}
`;

function page(title: string, body: string, script: string): Response {
  const nonce = crypto.randomUUID().replace(/-/g, "");
  const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
<style>
  body { font: 16px/1.5 system-ui, sans-serif; max-width: 26rem; margin: 3rem auto; padding: 0 1rem; color: #1d1d1f; }
  h1 { font-size: 1.4rem; } label { display: block; margin: .8rem 0 .2rem; } input[type=email], input[type=password], input[type=text] { width: 100%; padding: .5rem; box-sizing: border-box; }
  button { margin-top: 1rem; padding: .55rem 1rem; font-size: 1rem; cursor: pointer; } .muted { color: #666; font-size: .9rem; } #msg { color: #b00020; min-height: 1.5rem; }
  .choice { display: block; padding: .6rem; border: 1px solid #ccc; border-radius: 6px; margin: .4rem 0; }
</style></head>
<body>${body}<p id="msg" role="alert"></p>
<script nonce="${nonce}">${SCRIPT_HELPERS}${script}</script>
</body></html>`;
  return new Response(html, {
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
      "content-security-policy": `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'unsafe-inline'; connect-src 'self'; form-action 'none'; frame-ancestors 'none'; base-uri 'none'`,
      "x-content-type-options": "nosniff",
      "referrer-policy": "no-referrer",
    },
  });
}

/** `forApp`: an AI app sent the person here. Otherwise they opened the page themselves, to see their invitations. */
export function signInPage(forApp: boolean): Response {
  return page(
    "Sign in",
    `<h1>${forApp ? "Sign in to your sales data" : "Sign in to see your invitations"}</h1>
<p class="muted">${forApp ? "An AI app wants to work with your company's sales data. Sign in, or create an account if you are new." : "Use the email address you were invited with. Create an account with it if you are new."}</p>
<label for="email">Email</label><input id="email" type="email" autocomplete="email" required>
<label for="password">Password (10 characters or more)</label><input id="password" type="password" autocomplete="current-password" required minlength="10">
<div id="nameRow" hidden><label for="name">Your name</label><input id="name" type="text" autocomplete="name" maxlength="80"></div>
<button id="go">Sign in</button>
<p class="muted"><a href="#" id="toggle">New here? Create an account</a></p>`,
    `
let creating = false;
document.getElementById("toggle").addEventListener("click", (e) => {
  e.preventDefault();
  creating = !creating;
  document.getElementById("nameRow").hidden = !creating;
  document.getElementById("go").textContent = creating ? "Create account" : "Sign in";
  e.target.textContent = creating ? "Already have an account? Sign in" : "New here? Create an account";
});
document.getElementById("go").addEventListener("click", async () => {
  say("");
  const email = document.getElementById("email").value.trim();
  const password = document.getElementById("password").value;
  const name = document.getElementById("name").value.trim() || email.split("@")[0];
  try {
    const data = creating
      ? await post("/api/auth/sign-up/email", { email, password, name })
      : await post("/api/auth/sign-in/email", { email, password });
    if (signedQuery()) follow(data, "You are signed in. You can close this tab.");
    else location.href = "/invitations";
  } catch (err) { say(err.message); }
});`,
  );
}

// The browser stays signed in between connections. Without this link, a second
// person on the same computer would connect as the first one.
const signedInAs = (email: string) => `<p class="muted">Signed in as <strong>${escapeHtml(email)}</strong>. <a href="#" id="switch">Use another account</a></p>`;
const SWITCH_ACCOUNT = `
document.getElementById("switch").addEventListener("click", async (e) => {
  e.preventDefault();
  try { await post("/api/auth/sign-out", {}); location.href = "/sign-in" + location.search; } catch (err) { say(err.message); }
});`;

/** `invitations` is null when the person's email isn't verified: then the page says nothing about them. */
export function invitationsPage(email: string, invitations: { id: string; company: string; role: string }[] | null): Response {
  const list = (invitations ?? [])
    .map(
      (i) =>
        `<div class="choice"><strong>${escapeHtml(i.company)}</strong> invites you as ${escapeHtml(i.role)}.<br>
<button data-id="${escapeHtml(i.id)}" data-do="accept">Accept</button> <button data-id="${escapeHtml(i.id)}" data-do="reject">Decline</button></div>`,
    )
    .join("\n");
  const none = invitations ? "<p>You have no open invitations.</p>" : "<p>Your email address isn't verified yet, so invitations can't be shown or accepted. This server sends no email: ask its operator to verify your address, then reload this page.</p>";
  return page(
    "Your invitations",
    `<h1>Your invitations</h1>${signedInAs(email)}<div id="list">${list || none}</div>`,
    `${SWITCH_ACCOUNT}
document.querySelectorAll("button[data-id]").forEach((b) => b.addEventListener("click", async () => {
  say("");
  try {
    await post("/api/auth/organization/" + b.dataset.do + "-invitation", { invitationId: b.dataset.id });
    document.getElementById("list").textContent = b.dataset.do === "accept"
      ? "Accepted. In your AI app, disconnect this connector, connect it again and pick the new company."
      : "Declined.";
  } catch (err) { say(err.message); }
}));`,
  );
}

export function selectCompanyPage(companies: { id: string; name: string; role: string }[], email: string): Response {
  const items = companies
    .map(
      (c, i) =>
        `<label class="choice"><input type="radio" name="org" value="${escapeHtml(c.id)}"${i === 0 ? " checked" : ""}> ${escapeHtml(c.name)} <span class="muted">(${escapeHtml(c.role)})</span></label>`,
    )
    .join("\n");
  return page(
    "Choose a company",
    `<h1>Which company is this connection for?</h1>
${signedInAs(email)}
<p class="muted">The AI app will see only the data of the company you choose. To work in another company later, connect again.</p>
${items || "<p>You are not a member of any company.</p>"}
<button id="go"${companies.length ? "" : " disabled"}>Continue</button>`,
    `
document.getElementById("go").addEventListener("click", async () => {
  say("");
  const picked = document.querySelector('input[name="org"]:checked');
  if (!picked) return say("Choose a company first.");
  try {
    await post("/api/auth/organization/set-active", { organizationId: picked.value });
    follow(await post("/api/auth/oauth2/continue", { postLogin: true }), "Done. You can close this tab.");
  } catch (err) { say(err.message); }
});${SWITCH_ACCOUNT}`,
  );
}

export function consentPage(input: { clientName: string; companyName: string; email: string; scopes: string[] }): Response {
  const scopes = input.scopes.length ? input.scopes.map((s) => `<li>${escapeHtml(s)}</li>`).join("") : "<li>(no extra permissions)</li>";
  return page(
    "Allow access?",
    `<h1>Allow ${escapeHtml(input.clientName)} to use your sales data?</h1>
<p>Signed in as <strong>${escapeHtml(input.email)}</strong>, company <strong>${escapeHtml(input.companyName)}</strong>.</p>
<p class="muted">It will act as you in this company only: read its sales data and record orders, and, if you are an admin there, change its settings and members. It asks for:</p>
<ul>${scopes}</ul>
<button id="allow">Allow</button> <button id="deny">Deny</button>`,
    `
async function answer(accept) {
  say("");
  try { follow(await post("/api/auth/oauth2/consent", { accept }), accept ? "Allowed. You can close this tab." : "Denied. You can close this tab."); }
  catch (err) { say(err.message); }
}
document.getElementById("allow").addEventListener("click", () => answer(true));
document.getElementById("deny").addEventListener("click", () => answer(false));`,
  );
}

export function messagePage(title: string, text: string, status = 200): Response {
  const response = page(title, `<h1>${escapeHtml(title)}</h1><p>${escapeHtml(text)}</p>`, "");
  return new Response(response.body, { status, headers: response.headers });
}
