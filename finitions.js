'use strict';

// Finitions : thème et couleur, statistiques, « Mix du jour » et mode voiture.

/* ---------- Thème et couleur ---------- */

const COULEURS = {
  '': 'Violet', '#2f7cf6': 'Bleu', '#1f9d57': 'Vert', '#e5484d': 'Rouge', '#e8710a': 'Orange', '#d6409f': 'Rose'
};

function appliquerApparence() {
  const racine = document.documentElement;
  if (prefs.theme) racine.dataset.theme = prefs.theme;
  else delete racine.dataset.theme;
  if (prefs.couleur) racine.style.setProperty('--accent', prefs.couleur);
  else racine.style.removeProperty('--accent');
  // La barre du haut de l'iPhone suit le thème.
  document.querySelectorAll('meta[name="theme-color"]').forEach((meta) => {
    const sombre = prefs.theme ? prefs.theme === 'dark' : meta.media.includes('dark');
    meta.content = sombre ? '#101014' : '#f4f4f6';
  });
}

/* ---------- Mix du jour ---------- */

const TAILLE_MIX = 20;

// Un nombre qui ne change pas de la journée pour un morceau donné.
function tirage(texte) {
  let h = 2166136261;
  for (const c of texte) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
  // Brassage final : deux jours ou deux morceaux voisins donnent des nombres sans rapport.
  h = Math.imul(h ^ (h >>> 16), 2246822507);
  h = Math.imul(h ^ (h >>> 13), 3266489909);
  return (h ^ (h >>> 16)) >>> 0;
}

function mixDuJour(liste, jour = new Date().toDateString()) {
  return liste.map((p) => [tirage(`${jour}|${p.id}`), p])
    .sort((a, b) => a[0] - b[0])
    .slice(0, TAILLE_MIX)
    .map(([, p]) => p);
}

/* ---------- Statistiques ---------- */

function statistiques() {
  const ecoutes = pistes.filter((p) => p.ecoutes).sort((a, b) => b.ecoutes - a.ecoutes || comparer(a.nom, b.nom));
  const artistes = new Map();
  ecoutes.forEach((p) => p.artistes.split(', ').filter(Boolean).forEach((a) => {
    const cle = sansAccents(a);
    const total = artistes.get(cle) || { nom: a, ecoutes: 0 };
    total.ecoutes += p.ecoutes;
    artistes.set(cle, total);
  }));
  return {
    total: ecoutes.reduce((n, p) => n + p.ecoutes, 0),
    morceaux: ecoutes.slice(0, 10),
    artistes: [...artistes.values()].sort((a, b) => b.ecoutes - a.ecoutes || comparer(a.nom, b.nom)).slice(0, 5)
  };
}

function afficherStats() {
  const zone = $('stats');
  zone.textContent = '';
  const s = statistiques();
  zone.append(element('p', 'aide', `${pistes.length} morceau(x), ${s.total} écoute(s). Une écoute compte après 30 secondes.`));
  const classement = (titre, lignes) => {
    if (!lignes.length) return;
    const liste = element('ol', 'classement');
    lignes.forEach((l) => liste.append(element('li', '', `${l.nom} — ${l.ecoutes}`)));
    zone.append(element('p', 'gras', titre), liste);
  };
  classement('Morceaux les plus écoutés', s.morceaux);
  classement('Artistes les plus écoutés', s.artistes);
}

/* ---------- Mode voiture ---------- */

let veille = null;

// Garde l'écran allumé tant que le mode voiture est ouvert.
async function garderEcran() {
  if ($('voiture').hidden || !navigator.wakeLock || document.visibilityState !== 'visible') return;
  try { veille = await navigator.wakeLock.request('screen'); } catch { /* refusé : l'écran s'éteindra */ }
}

function ouvrirVoiture() {
  $('voiture').hidden = false;
  garderEcran();
}

function fermerVoiture() {
  $('voiture').hidden = true;
  veille?.release().catch(() => {});
  veille = null;
}

/* ---------- Branchements ---------- */

$('theme').value = prefs.theme || '';
$('theme').onchange = (e) => { prefs.theme = e.target.value; garderPrefs(); appliquerApparence(); };
for (const [valeur, nom] of Object.entries(COULEURS)) {
  const bouton = element('button', 'pastille');
  bouton.type = 'button';
  bouton.style.background = valeur || '#7c5cff';
  bouton.setAttribute('aria-label', nom);
  bouton.setAttribute('aria-pressed', String((prefs.couleur || '') === valeur));
  bouton.onclick = () => {
    prefs.couleur = valeur;
    garderPrefs();
    appliquerApparence();
    document.querySelectorAll('.pastille').forEach((b) => b.setAttribute('aria-pressed', String(b === bouton)));
  };
  $('couleurs').append(bouton);
}
appliquerApparence();

$('statistiques').ontoggle = () => { if ($('statistiques').open) afficherStats(); };
$('ouvrir-voiture').onclick = ouvrirVoiture;
$('quitter-voiture').onclick = fermerVoiture;
$('v-precedent').onclick = precedent;
document.addEventListener('visibilitychange', garderEcran);
