#!/usr/bin/env node
import { execFileSync } from 'node:child_process';

const projectId = process.argv[2] || 'tierlock-live';
const gcloudBin = process.env.GCLOUD_BIN || '/opt/google-cloud-cli/bin/gcloud';

function getAccessToken() {
  return execFileSync(gcloudBin, ['auth', 'print-access-token'], {
    encoding: 'utf8',
  }).trim();
}

async function apiRequest(url, options = {}) {
  const token = getAccessToken();
  const headers = {
    Authorization: `Bearer ${token}`,
    'x-goog-user-project': projectId,
    'Content-Type': 'application/json',
    ...(options.headers || {}),
  };
  const res = await fetch(url, { ...options, headers });
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = { raw: text };
  }
  return { ok: res.ok, status: res.status, json };
}

async function waitOperation(opName) {
  for (let i = 0; i < 30; i++) {
    const res = await apiRequest(`https://firebase.googleapis.com/v1beta1/${opName}`);
    if (res.ok && res.json?.done) {
      if (res.json.error) {
        throw new Error(`Operation failed: ${JSON.stringify(res.json.error)}`);
      }
      return res.json.response;
    }
    await new Promise((r) => setTimeout(r, 2000));
  }
  throw new Error(`Timed out waiting for ${opName}`);
}

async function main() {
  // 1. Add Firebase to GCP project if needed
  const fbProj = await apiRequest(`https://firebase.googleapis.com/v1beta1/projects/${projectId}`);
  if (!fbProj.ok) {
    console.log(`Adding Firebase to ${projectId}...`);
    const addRes = await apiRequest(
      `https://firebase.googleapis.com/v1beta1/projects/${projectId}:addFirebase`,
      { method: 'POST', body: JSON.stringify({}) }
    );
    if (!addRes.ok) {
      throw new Error(`addFirebase failed (${addRes.status}): ${JSON.stringify(addRes.json)}`);
    }
    if (addRes.json?.name && !addRes.json.done) {
      await waitOperation(addRes.json.name);
    }
  } else {
    console.log(`Firebase already active on ${projectId}`);
  }

  // 2. Ensure Web App exists
  const appsRes = await apiRequest(
    `https://firebase.googleapis.com/v1beta1/projects/${projectId}/webApps`
  );
  let app = appsRes.json?.apps?.[0];
  if (!app) {
    console.log('Creating Firebase Web App...');
    const createApp = await apiRequest(
      `https://firebase.googleapis.com/v1beta1/projects/${projectId}/webApps`,
      {
        method: 'POST',
        body: JSON.stringify({ displayName: 'TIERLOCK Web' }),
      }
    );
    if (!createApp.ok) {
      throw new Error(`createWebApp failed (${createApp.status}): ${JSON.stringify(createApp.json)}`);
    }
    app =
      createApp.json?.done === false ? await waitOperation(createApp.json.name) : createApp.json;
  }

  // 3. Fetch Web SDK Config
  const appId = app.appId;
  const cfgRes = await apiRequest(
    `https://firebase.googleapis.com/v1beta1/projects/${projectId}/webApps/${appId}/config`
  );
  if (!cfgRes.ok) {
    throw new Error(`getConfig failed (${cfgRes.status}): ${JSON.stringify(cfgRes.json)}`);
  }

  // 4. Initialize Identity Platform / Firebase Auth (disable Anonymous Auth, enable Email/Password)
  await apiRequest(
    `https://identitytoolkit.googleapis.com/v2/projects/${projectId}/identityPlatform:initializeAuth`,
    { method: 'POST', body: JSON.stringify({}) }
  );

  const authCfgGet = await apiRequest(
    `https://identitytoolkit.googleapis.com/admin/v2/projects/${projectId}/config`
  );
  const existingDomains = authCfgGet.json?.authorizedDomains || [];
  const domains = Array.from(
    new Set([
      ...existingDomains,
      'localhost',
      `${projectId}.firebaseapp.com`,
      `${projectId}.web.app`,
    ])
  );

  const authPatch = await apiRequest(
    `https://identitytoolkit.googleapis.com/admin/v2/projects/${projectId}/config?updateMask=signIn.email,signIn.anonymous,authorizedDomains`,
    {
      method: 'PATCH',
      body: JSON.stringify({
        signIn: {
          email: { enabled: true, passwordRequired: true },
          anonymous: { enabled: false },
        },
        authorizedDomains: domains,
      }),
    }
  );
  console.log(`Auth config updated (status ${authPatch.status})`);

  // 5. Ensure default Firebase Hosting site exists
  const siteCheck = await apiRequest(
    `https://firebasehosting.googleapis.com/v1beta1/projects/${projectId}/sites/${projectId}`
  );
  if (!siteCheck.ok) {
    const createSite = await apiRequest(
      `https://firebasehosting.googleapis.com/v1beta1/projects/${projectId}/sites?siteId=${projectId}`,
      { method: 'POST', body: JSON.stringify({ type: 'DEFAULT_SITE' }) }
    );
    console.log(`Hosting site check/create status: ${createSite.status}`);
  }

  console.log('FIREBASE_WEB_CONFIG=' + JSON.stringify(cfgRes.json));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
