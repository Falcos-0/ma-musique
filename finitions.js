'use strict';

// Finitions : thème et couleur, statistiques, « Mix du jour » et mode voiture.

/* ---------- Thème et couleur ---------- */

const COULEURS = {
  '': 'Violet', '#2468e0': 'Bleu', '#17834a': 'Vert', '#d0353c': 'Rouge', '#bf5407': 'Orange', '#c2328a': 'Rose'
};
// Teintes des versions précédentes, un peu trop claires pour lire du blanc dessus.
const ANCIENNES = {
  '#2f7cf6': '#2468e0', '#1f9d57': '#17834a', '#e5484d': '#d0353c', '#e8710a': '#bf5407', '#d6409f': '#c2328a'
};
prefs.couleur = ANCIENNES[prefs.couleur] || prefs.couleur || '';

function appliquerApparence() {
  const racine = document.documentElement;
  if (prefs.theme) racine.dataset.theme = prefs.theme;
  else delete racine.dataset.theme;
  if (prefs.couleur) racine.style.setProperty('--accent', prefs.couleur);
  else racine.style.removeProperty('--accent');
  // La barre du haut de l'iPhone suit le thème.
  document.querySelectorAll('meta[name="theme-color"]').forEach((meta) => {
    const sombre = prefs.theme ? prefs.theme === 'dark' : meta.media.includes('dark');
    meta.content = sombre ? '#0f0e13' : '#f5f4f8';
  });
  document.querySelectorAll('[data-theme-choix]').forEach((b) =>
    b.setAttribute('aria-pressed', String(b.dataset.themeChoix === (prefs.theme || ''))));
  document.querySelectorAll('.pastille').forEach((b) =>
    b.setAttribute('aria-pressed', String(b.dataset.couleur === prefs.couleur)));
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

function mixDuJour(liste, jour = new Date().toDateString(), taille = TAILLE_MIX) {
  return liste.map((p) => [tirage(`${jour}|${p.id}`), p])
    .sort((a, b) => a[0] - b[0])
    .slice(0, taille)
    .map(([, p]) => p);
}

/* ---------- Statistiques ---------- */

function statistiques() {
  const artistes = new Map();
  pistes.filter((p) => p.ecoutes).forEach((p) => artistesDe(p).forEach((a) => {
    const cle = sansAccents(a);
    const total = artistes.get(cle) || { nom: a, ecoutes: 0 };
    total.ecoutes += p.ecoutes;
    artistes.set(cle, total);
  }));
  return {
    total: pistes.reduce((n, p) => n + p.ecoutes, 0),
    temps: pistes.reduce((n, p) => n + p.ecoutes * p.duree, 0),
    morceaux: pistesDe('top').slice(0, 10),
    artistes: [...artistes.values()].sort((a, b) => b.ecoutes - a.ecoutes || comparer(a.nom, b.nom)).slice(0, 5)
  };
}

function dessinerStats() {
  const zone = $('stats');
  const s = statistiques();
  const chiffre = (n, texte) => {
    const bloc = element('div', '', texte);
    bloc.prepend(element('b', '', String(n)));
    return bloc;
  };
  const chiffres = element('div', 'chiffres');
  chiffres.append(chiffre(s.total, s.total > 1 ? 'écoutes' : 'écoute'), chiffre(pistes.length, pistes.length > 1 ? 'musiques' : 'musique'));
  if (s.temps) chiffres.append(chiffre(texteDuree(s.temps), 'de musique'));
  zone.replaceChildren(chiffres);
  if (!s.total) {
    zone.append(element('p', 'vide', 'Écoute quelques musiques pour voir tes préférées ici.'));
    return;
  }
  if (s.artistes.length) {
    const barres = element('ul', 'barres');
    s.artistes.forEach((a) => {
      const ligne = element('li');
      const legende = element('div', 'legende');
      legende.append(element('span', '', a.nom), element('span', '', String(a.ecoutes)));
      const barre = element('div', 'barre');
      barre.style.width = `${(a.ecoutes / s.artistes[0].ecoutes) * 100}%`;
      ligne.append(legende, barre);
      barres.append(ligne);
    });
    zone.append(element('h2', '', 'Tes artistes préférés'), barres);
  }
  const liste = element('ul', 'morceaux');
  liste.append(...s.morceaux.map((p) => ligneMorceau(p, 'top')));
  zone.append(element('h2', '', 'Tes morceaux préférés'), liste,
    element('p', 'aide centre', 'Une écoute compte après 30 secondes.'));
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

document.querySelectorAll('[data-theme-choix]').forEach((b) => {
  b.onclick = () => { prefs.theme = b.dataset.themeChoix; garderPrefs(); appliquerApparence(); };
});
for (const [valeur, nom] of Object.entries(COULEURS)) {
  const bouton = element('button', 'pastille');
  bouton.dataset.couleur = valeur;
  bouton.style.background = valeur || '#6c4cf1';
  bouton.setAttribute('aria-label', nom);
  bouton.onclick = () => { prefs.couleur = valeur; garderPrefs(); appliquerApparence(); };
  $('couleurs').append(bouton);
}
appliquerApparence();

$('ouvrir-voiture').onclick = ouvrirVoiture;
$('quitter-voiture').onclick = fermerVoiture;
$('v-precedent').onclick = precedent;
document.addEventListener('visibilitychange', garderEcran);
