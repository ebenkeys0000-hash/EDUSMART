import 'dotenv/config';
import crypto from 'node:crypto';
import {
  diagnoseSasPayConfig,
  fetchSasPayBeninNetworks,
  getSasPayConfig,
  verifySasPayWebhookSignature,
} from '../saspayService.ts';

async function runSasPaySandboxDiagnostics() {
  console.log('=== EDUSMART · Test de connexion SasPay Sandbox (BJ / XOF) ===\n');

  // 1. Vérification non-sensible de la lecture des variables serveur
  const diag = diagnoseSasPayConfig();
  console.log('[1/4] Variables environnement lues côté serveur :');
  console.log(`  • SASPAY_BASE_URL        : ${diag.baseUrl}`);
  console.log(`  • Mode Sandbox uniquement: ${diag.sandboxOnly ? 'OUI (OK)' : 'NON (ERREUR)'}`);
  console.log(
    `  • SASPAY_SECRET_KEY      : ${diag.hasSecretKey ? `PRÉSENTE (format=${diag.secretKeyFormat}, longueur=${diag.secretKeyLength})` : 'ABSENTE'}`
  );
  console.log(
    `  • SASPAY_WEBHOOK_SECRET  : ${diag.hasWebhookSecret ? `PRÉSENT (longueur=${diag.webhookSecretLength})` : 'ABSENT'}`
  );

  let config;
  try {
    config = getSasPayConfig();
    console.log('[PASS] Configuration SasPay Sandbox valide (URL & garde-fou Sandbox).\n');
  } catch (err: any) {
    console.error(`[FAIL] Configuration SasPay invalide : ${err?.message || err}\n`);
    process.exit(1);
  }

  // 2. Test connectivité publique Sandbox (/countries/)
  console.log('[2/4] Test connectivité publique Sandbox (/countries/)...');
  try {
    const countriesResp = await fetch(`${config.baseUrl}/countries/`, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(10000),
    });
    const countriesJson: any = await countriesResp.json().catch(() => ({}));
    const list: any[] = Array.isArray(countriesJson?.data)
      ? countriesJson.data
      : Array.isArray(countriesJson?.results)
        ? countriesJson.results
        : [];
    const benin = list.find(
      (c) => String(c?.iso_code || c?.code || '').toUpperCase() === 'BJ'
    );

    if (!countriesResp.ok || !benin) {
      console.error(
        `[FAIL] Endpoint /countries/ HTTP ${countriesResp.status} (Bénin BJ trouvé: ${Boolean(benin)}).`
      );
      process.exit(1);
    }
    console.log(
      `[PASS] Sandbox joignable — Bénin détecté : ${benin.name} (${benin.iso_code} / ${benin.default_currency}, id=${benin.id}).\n`
    );
  } catch (err: any) {
    console.error(`[FAIL] Erreur réseau vers SasPay Sandbox : ${err?.message || err}\n`);
    process.exit(1);
  }

  // 3. Test authentification Bearer + récupération des réseaux Mobile Money BJ
  console.log('[3/4] Test authentification Bearer & récupération des réseaux BJ (/networks/?country=BJ)...');
  let networksOk = false;
  try {
    const networks = await fetchSasPayBeninNetworks(true);
    networksOk = true;
    console.log(`[PASS] Authentification réussie ! ${networks.length} réseau(x) Mobile Money BJ récupéré(s) :`);
    for (const net of networks) {
      console.log(`   - ${net.code} : ${net.name} (${net.country}/${net.currency})`);
    }
    console.log('');
  } catch (err: any) {
    console.error(`[FAIL] Échec authentification / méthodes de paiement : ${err?.message || err}`);
    if (diag.secretKeyFormat === 'missing') {
      console.error('  -> Définissez SASPAY_SECRET_KEY dans votre environnement serveur (ex: sk_test_...).');
    } else if (diag.secretKeyFormat === 'public_key') {
      console.error('  -> Vous avez fourni une clé publique (pk_...). Utilisez la clé secrète (sk_test_...).');
    } else if (diag.secretKeyFormat === 'live_key') {
      console.error('  -> Clé de production (sk_live_...) détectée. Utilisez une clé Sandbox (sk_test_...).');
    } else {
      console.error(
        '  -> SasPay Sandbox a refusé la clé (401). Vérifiez dans votre tableau de bord SasPay Sandbox que la clé est active, non révoquée et dispose du scope PAYIN.'
      );
    }
    console.log('');
  }

  // 4. Vérification locale de signature HMAC-SHA256 webhook
  console.log('[4/4] Test vérification signature HMAC-SHA256 (SASPAY_WEBHOOK_SECRET)...');
  if (!config.webhookSecret) {
    console.warn('[WARN] SASPAY_WEBHOOK_SECRET non défini : le récepteur /api/webhooks/saspay rejettera les webhooks.\n');
  } else {
    const ts = String(Math.floor(Date.now() / 1000));
    const sampleBody = JSON.stringify({ event: 'payment.pending', data: { id: 'test-probe' } });
    const sig = crypto
      .createHmac('sha256', config.webhookSecret)
      .update(`${ts}.${sampleBody}`, 'utf8')
      .digest('hex');

    const check = verifySasPayWebhookSignature(
      { 'x-webhook-timestamp': ts, 'x-webhook-signature': sig },
      sampleBody
    );
    if (!check.valid) {
      console.error(`[FAIL] Vérification HMAC webhook échouée : ${check.reason}\n`);
      process.exit(1);
    }
    console.log('[PASS] Signature HMAC-SHA256 webhook vérifiée avec succès.\n');
  }

  if (!networksOk) {
    process.exit(1);
  }

  console.log('=== TOUS LES TESTS SASPAY SANDBOX ONT RÉUSSI ===');
}

runSasPaySandboxDiagnostics().catch((err) => {
  console.error('Erreur fatale script test-saspay:', err);
  process.exit(1);
});
