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

const tirerAuSort = (liste, jour) => liste.map((p) => [tirage(`${jour}|${p.id}`), p])
  .sort((a, b) => a[0] - b[0])
  .map(([, p]) => p);

// 8 morceaux que tu aimes (favoris ou souvent écoutés), 6 oubliés, et le reste au hasard.
function mixDuJour(liste, jour = jourLocal(), taille = TAILLE_MIX) {
  const melange = tirerAuSort(liste, jour);
  const choisis = new Set();
  const prendre = (combien, garder) => {
    for (const p of melange) {
      if (combien <= 0) return;
      if (!choisis.has(p) && garder(p)) { choisis.add(p); combien--; }
    }
  };
  const moyenne = liste.reduce((n, p) => n + (p.ecoutes || 0), 0) / (liste.length || 1);
  const ilYa3Semaines = Date.now() - 21 * 86400000;
  prendre(Math.round(taille * .4), (p) => p.favori || p.ecoutes > Math.max(2, moyenne));
  prendre(Math.round(taille * .3), (p) => (p.infos?.derniere || 0) < ilYa3Semaines);
  prendre(taille - choisis.size, () => true);
  // Remélangés, sans deux fois de suite le même artiste quand c'est possible.
  const reste = tirerAuSort([...choisis], `${jour} ordre`);
  const ordreDuMix = [];
  const artiste = (p) => sansAccents((p?.artistes || '').split(',')[0]);
  while (reste.length) {
    const avant = artiste(ordreDuMix.at(-1));
    const i = Math.max(0, reste.findIndex((p) => !avant || artiste(p) !== avant));
    ordreDuMix.push(...reste.splice(i, 1));
  }
  return ordreDuMix;
}

// Choisi une fois par jour et gardé : il ne change pas pendant qu'on l'écoute.
function mixGarde() {
  const jour = jourLocal();
  const garde = JSON.parse(localStorage.getItem('mix') || 'null');
  const liste = garde?.jour === jour ? garde.ids.map(trouver).filter(Boolean) : [];
  if (!pistes.length || (liste.length && liste.length >= Math.min(TAILLE_MIX, pistes.length))) return liste;
  // Nouveau jour, ou morceaux supprimés et bibliothèque agrandie depuis : on complète.
  const neuf = [...liste, ...mixDuJour(pistes.filter((p) => !liste.includes(p)), jour, TAILLE_MIX - liste.length)];
  localStorage.setItem('mix', JSON.stringify({ jour, ids: neuf.map((p) => p.id) }));
  return neuf;
}

/* ---------- Statistiques ---------- */

// Période affichée : '' (depuis le début), « 2026 » ou « 2026-12 ».
let periode = '';

const ecoutesDe = (piste, p) => (p ? Object.entries(piste.infos.mois || {}).reduce((n, [mois, e]) => n + (mois.startsWith(p) ? e : 0), 0) : piste.ecoutes);
const nomDuMois = (mois, options = { month: 'long', year: 'numeric' }) => {
  const nom = new Date(`${mois}-15T12:00`).toLocaleDateString('fr-FR', options);
  return nom[0].toUpperCase() + nom.slice(1);
};

function statistiques(p = '') {
  const ecoutees = pistes.map((piste) => ({ piste, n: ecoutesDe(piste, p) })).filter((e) => e.n);
  const artistes = new Map();
  ecoutees.forEach(({ piste, n }) => artistesDe(piste).forEach((a) => {
    const cle = sansAccents(a);
    const total = artistes.get(cle) || { nom: a, ecoutes: 0 };
    total.ecoutes += n;
    artistes.set(cle, total);
  }));
  return {
    total: ecoutees.reduce((n, e) => n + e.n, 0),
    temps: ecoutees.reduce((n, e) => n + e.n * e.piste.duree, 0),
    morceaux: ecoutees.sort((a, b) => b.n - a.n || comparer(a.piste.nom, b.piste.nom)).slice(0, 10).map((e) => e.piste),
    artistes: [...artistes.values()].sort((a, b) => b.ecoutes - a.ecoutes || comparer(a.nom, b.nom)).slice(0, 5)
  };
}

// Les mois où il y a eu des écoutes, du plus ancien au plus récent.
const moisEcoutes = () => [...new Set(pistes.flatMap((p) => Object.keys(p.infos.mois || {})))].sort();

function barres(lignes) {
  const liste = element('ul', 'barres');
  const maximum = Math.max(...lignes.map((l) => l.n));
  lignes.forEach(({ nom, n }) => {
    const ligne = element('li');
    const legende = element('div', 'legende');
    legende.append(element('span', '', nom), element('span', '', String(n)));
    const barre = element('div', 'barre');
    barre.style.width = `${(n / maximum) * 100}%`;
    ligne.append(legende, barre);
    liste.append(ligne);
  });
  return liste;
}

// Passe au mois ou à l'année d'avant ou d'après.
function decalerPeriode(sens) {
  const [annee, mois] = periode.split('-').map(Number);
  if (!mois) return String(annee + sens);
  const total = annee * 12 + mois - 1 + sens;
  return `${Math.floor(total / 12)}-${String((total % 12) + 1).padStart(2, '0')}`;
}

function choixDePeriode() {
  const ceMois = jourLocal().slice(0, 7);
  const segments = element('div', 'segments');
  segments.id = 'periodes';
  segments.setAttribute('role', 'group');
  segments.setAttribute('aria-label', 'Période');
  for (const [texte, longueur] of [['Mois', 7], ['Année', 4], ['Tout', 0]]) {
    const b = element('button', '', texte);
    b.setAttribute('aria-pressed', String(periode.length === longueur));
    b.onclick = () => { periode = ceMois.slice(0, longueur); dessinerStats(); };
    segments.append(b);
  }
  if (!periode) return [segments];
  const premier = (moisEcoutes()[0] || ceMois).slice(0, periode.length);
  const fleches = element('div', 'fleches');
  const fleche = (ic, texte, sens, bloquee) => {
    const b = boutonIcone(ic, texte);
    b.disabled = bloquee;
    b.onclick = () => { periode = decalerPeriode(sens); dessinerStats(); };
    return b;
  };
  fleches.append(
    fleche('gauche', 'Avant', -1, periode <= premier),
    element('b', '', periode.length === 7 ? nomDuMois(periode) : periode),
    fleche('droite', 'Après', 1, periode >= ceMois.slice(0, periode.length))
  );
  return [segments, fleches];
}

function dessinerStats() {
  const zone = $('stats');
  const s = statistiques(periode);
  const chiffre = (n, texte) => {
    const bloc = element('div', '', texte);
    bloc.prepend(element('b', '', String(n)));
    return bloc;
  };
  const chiffres = element('div', 'chiffres');
  chiffres.append(chiffre(s.total, s.total > 1 ? 'écoutes' : 'écoute'));
  if (!periode) chiffres.append(chiffre(pistes.length, pistes.length > 1 ? 'musiques' : 'musique'));
  if (s.temps) chiffres.append(chiffre(texteDuree(s.temps), 'de musique'));
  zone.replaceChildren(...choixDePeriode(), chiffres);
  if (!s.total) {
    zone.append(element('p', 'vide', periode ? 'Aucune écoute comptée sur cette période.' : 'Écoute quelques musiques pour voir tes préférées ici.'));
  }
  if (s.artistes.length) zone.append(element('h2', '', 'Tes artistes préférés'), barres(s.artistes.map((a) => ({ nom: a.nom, n: a.ecoutes }))));
  if (s.total) {
    const liste = element('ul', 'morceaux');
    liste.append(...s.morceaux.map((p) => {
      const ligne = ligneMorceau(p, 'top');
      ligne.dataset.vue = 'stats';
      ligne.querySelector('.infos').textContent = infosDe(p, 'stats');
      return ligne;
    }));
    zone.append(element('h2', '', 'Tes morceaux préférés'), liste);
  }
  if (periode.length === 4 && s.total) {
    const mois = moisEcoutes().filter((m) => m.startsWith(periode));
    zone.append(element('h2', '', 'Mois par mois'),
      barres(mois.map((m) => ({ nom: nomDuMois(m, { month: 'long' }), n: pistes.reduce((n, p) => n + ecoutesDe(p, m), 0) }))));
  }
  zone.append(element('p', 'aide centre', `Une écoute compte après 30 secondes.${periode ? ' Les mois sont comptés depuis la version 11.' : ''}`));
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
