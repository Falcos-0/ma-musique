'use strict';

// Briques communes de l'interface : icônes, messages, panneaux et passage d'un écran à l'autre.

const $ = (id) => document.getElementById(id);

function element(balise, classe, texte) {
  const e = document.createElement(balise);
  if (classe) e.className = classe;
  if (texte) e.textContent = texte;
  return e;
}

/* ---------- Icônes ---------- */

function icone(nom) {
  const espace = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(espace, 'svg');
  svg.setAttribute('class', 'ic');
  svg.setAttribute('aria-hidden', 'true');
  const use = document.createElementNS(espace, 'use');
  use.setAttribute('href', `#i-${nom}`);
  svg.append(use);
  return svg;
}

function changerIcone(e, nom) {
  e.querySelector('.ic use').setAttribute('href', `#i-${nom}`);
}

function boutonIcone(nom, texte, classe = 'rond') {
  const b = element('button', classe);
  b.setAttribute('aria-label', texte);
  b.append(icone(nom));
  return b;
}

document.querySelectorAll('[data-ic]').forEach((e) => e.prepend(icone(e.dataset.ic)));

/* ---------- Petit message en bas de l'écran ---------- */

let effacement = null;

// Plus le message est long, plus il reste affiché.
function dire(texte, duree = 2500 + texte.length * 50) {
  const m = $('message');
  // Rouvert à chaque fois : il passe ainsi devant le panneau ouvert, au lieu d'être caché derrière.
  if (m.showPopover) {
    if (m.matches(':popover-open')) m.hidePopover();
    m.showPopover();
  }
  m.textContent = texte;
  clearTimeout(effacement);
  effacement = setTimeout(() => {
    m.textContent = '';
    if (m.hidePopover && m.matches(':popover-open')) m.hidePopover();
  }, duree);
}

// Ce que l'utilisateur vient de demander est fait : une coche et quelques mots, pendant 2 secondes.
function confirme(texte) {
  dire(texte, 2000);
  $('message').prepend(icone('coche'));
}

/* ---------- Panneaux ---------- */

// Toucher à côté d'un panneau, ou un bouton « Annuler », le ferme.
document.querySelectorAll('dialog').forEach((d) => {
  d.addEventListener('click', (e) => {
    if (e.target.closest('[data-fermer]')) return d.close();
    if (e.target !== d) return;
    const r = d.getBoundingClientRect();
    if (e.clientY < r.top || e.clientY > r.bottom || e.clientX < r.left || e.clientX > r.right) d.close();
  });
});

// Propose une liste de choix ; renvoie la valeur touchée, ou undefined si on annule.
function proposer(titre, choix, actuel) {
  $('options-titre').textContent = titre;
  const liste = $('options-liste');
  liste.textContent = '';
  return new Promise((resoudre) => {
    let resultat;
    for (const { valeur, texte, ic, danger } of choix) {
      const b = element('button', danger ? 'rangee danger' : 'rangee');
      if (ic) b.append(icone(ic));
      b.append(element('span', '', texte));
      if (valeur === actuel) {
        b.setAttribute('aria-current', 'true');
        b.append(icone('coche'));
      }
      b.onclick = () => { resultat = valeur; $('options').close(); };
      liste.append(b);
    }
    $('options').onclose = () => resoudre(resultat);
    $('options').showModal();
  });
}

function confirmer(titre, texte, action) {
  $('confirmation-titre').textContent = titre;
  $('confirmation-texte').textContent = texte;
  $('confirmation-oui').textContent = action;
  return new Promise((resoudre) => {
    let oui = false;
    $('confirmation-oui').onclick = () => { oui = true; $('confirmation').close(); };
    $('confirmation').onclose = () => resoudre(oui);
    $('confirmation').showModal();
  });
}

// Demande un nom de playlist ; renvoie null si annulé ou vide.
function demanderNom(actuel = '') {
  $('nom-saisie').value = actuel;
  $('nom').returnValue = '';
  return new Promise((resoudre) => {
    $('nom').onclose = () => resoudre(($('nom').returnValue === 'ok' && $('nom-saisie').value.trim()) || null);
    $('nom').showModal();
  });
}

/* ---------- Écrans ---------- */

const ONGLETS = ['accueil', 'recherche', 'musiques', 'playlists', 'ajouter'];
let page = 'accueil';
let onglet = 'accueil';

function allerA(nom) {
  page = nom;
  // Le contenu d'une playlist garde allumé l'onglet d'où l'on vient.
  if (ONGLETS.includes(nom)) onglet = nom;
  if (nom === 'reglages' || nom === 'stats') onglet = 'accueil';
  document.querySelectorAll('.page').forEach((p) => { p.hidden = p.id !== `page-${nom}`; });
  document.querySelectorAll('nav [data-onglet]').forEach((b) => {
    if (b.dataset.onglet === onglet) b.setAttribute('aria-current', 'page');
    else b.removeAttribute('aria-current');
  });
  if (!ONGLETS.includes(nom)) $(`page-${nom}`).scrollTop = 0;
  dessiner();
}

document.querySelectorAll('nav [data-onglet]').forEach((b) => {
  b.onclick = () => {
    // Toucher l'onglet où l'on est déjà remonte en haut.
    if (page === b.dataset.onglet) $(`page-${page}`).scrollTop = 0;
    else allerA(b.dataset.onglet);
    if (page === 'recherche') $('chercher').focus();   // le clavier s'ouvre tout de suite
  };
});
document.querySelectorAll('[data-aller]').forEach((b) => { b.onclick = () => allerA(b.dataset.aller); });
