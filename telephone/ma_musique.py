"""Programme iPhone de « Ma Musique », à lancer dans a-Shell (ou a-Shell mini).

    python ma_musique.py cle               enregistre la clé GitHub sur ce téléphone
    python ma_musique.py LIEN [PLAYLIST]   télécharge une musique et l'envoie dans l'appli
    python ma_musique.py maj               met à jour ce programme et yt-dlp

Il fait le travail du PC : télécharger (yt-dlp), mettre au même volume (ffmpeg), déposer dans
« musiques/ » du dépôt privé. L'appli récupère ensuite la musique et l'efface du dépôt.
La clé reste dans un fichier de ce téléphone ; elle n'est jamais écrite ici ni affichée.
"""
import base64
import json
import os
import re
import runpy
import ssl
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request
from pathlib import Path
from urllib.parse import parse_qs, urlparse

API = os.environ.get('MM_API', 'https://api.github.com/repos/Falcos-0/ma-musique-prive')
ICI = 'https://falcos-0.github.io/ma-musique/telephone/ma_musique.py'
FICHIER_CLE = Path(os.environ.get('MM_CLE', Path.home() / 'Library' / 'ma-musique-cle.txt'))
SITES = {'youtube.com', 'www.youtube.com', 'm.youtube.com', 'music.youtube.com', 'youtu.be'}
TAILLE_MAX = 95 * 1024 * 1024   # GitHub refuse les fichiers de plus de 100 Mo
ESSAIS = 8


class Souci(Exception):
    """Problème à expliquer simplement, sans détail technique."""


def dire(texte):
    print(texte, flush=True)


def ouvrir(requete, delai=120):
    try:
        import certifi
        contexte = ssl.create_default_context(cafile=certifi.where())
    except ImportError:
        contexte = ssl.create_default_context()
    return urllib.request.urlopen(requete, timeout=delai, context=contexte)


# ---------- GitHub ----------

def github(chemin, donnees=None, methode=None, cle=None):
    cle = cle or (FICHIER_CLE.read_text('utf-8').strip() if FICHIER_CLE.exists() else '')
    if not cle:
        raise Souci('Il manque la clé GitHub. Lance d’abord :\npython ~/Documents/ma_musique.py cle')
    requete = urllib.request.Request(
        f'{API}{chemin}', method=methode or ('POST' if donnees is not None else 'GET'),
        data=None if donnees is None else json.dumps(donnees).encode(),
        headers={'Authorization': f'Bearer {cle}', 'Accept': 'application/vnd.github+json',
                 'Content-Type': 'application/json', 'User-Agent': 'ma-musique'})
    with ouvrir(requete) as reponse:
        return json.loads(reponse.read() or b'null')


def deposer_blob(octets, cle=None):
    contenu = base64.b64encode(octets).decode()
    return github('/git/blobs', {'content': contenu, 'encoding': 'base64'}, cle=cle)['sha']


def envoyer(nom, octets, playlist):
    """Ajoute la musique (et sa playlist) en une seule fois, et vide l'historique quand c'est possible."""
    audio = deposer_blob(octets)
    annexe = playlist and deposer_blob(json.dumps({'playlist': playlist}, ensure_ascii=False).encode())
    for _ in range(5):
        tete = github('/git/ref/heads/main')['object']['sha']
        arbre = github(f'/git/commits/{tete}')['tree']['sha']
        presents = {f['path'] for f in github(f'/git/trees/{arbre}?recursive=1')['tree']}
        libre, n = nom, 2
        while f'musiques/{libre}.m4a' in presents:
            libre, n = f'{nom} ({n})', n + 1
        ajouts = [{'path': f'musiques/{libre}.m4a', 'mode': '100644', 'type': 'blob', 'sha': audio}]
        if annexe:
            ajouts.append({'path': f'musiques/{libre}.m4a.json', 'mode': '100644', 'type': 'blob', 'sha': annexe})
        neuf = github('/git/trees', {'base_tree': arbre, 'tree': ajouts})['sha']
        # Un commit sans parent oublie les musiques déjà reçues. On s'en abstient si le PC a du
        # travail en cours, ou si quelqu'un a écrit entre-temps.
        vider = not any(p.startswith('demandes/') for p in presents)
        commit = github('/git/commits', {'message': 'Musique prête', 'tree': neuf, 'parents': [] if vider else [tete]})['sha']
        if github('/git/ref/heads/main')['object']['sha'] != tete:
            continue
        try:
            github('/git/refs/heads/main', {'sha': commit, 'force': vider}, 'PATCH')
            return libre
        except urllib.error.HTTPError as erreur:
            if erreur.code not in (409, 422):
                raise
            time.sleep(1)
    raise Souci('Le dépôt GitHub est occupé. Réessaie dans une minute.')


def enregistrer_cle():
    dire('Colle ta clé GitHub, puis appuie sur Entrée :')
    cle = input().strip()
    if not cle:
        raise Souci('Rien n’a été collé.')
    try:
        deposer_blob(b'essai', cle)   # vérifie le droit d'écrire, sans rien changer au dépôt
    except urllib.error.HTTPError as erreur:
        if erreur.code in (401, 403, 404):
            raise Souci('Clé refusée. Vérifie le dépôt choisi (ma-musique-prive) et le droit « Contents : Read and write ».')
        raise
    FICHIER_CLE.parent.mkdir(parents=True, exist_ok=True)
    FICHIER_CLE.write_text(cle, 'utf-8')
    FICHIER_CLE.chmod(0o600)
    dire('Clé enregistrée. Elle reste sur ce téléphone.')


# ---------- YouTube ----------

def propre(titre):
    """« GAZO - DIE (Clip officiel) » devient « GAZO - DIE » (comme sur le PC)."""
    mots = r'clip|officiel|official|audio|vid[eé]o|lyrics?|paroles|visualizer'
    titre = re.sub(rf'\s*[\(\[][^\)\]]*\b(?:{mots})\b[^\)\]]*[\)\]]', '', titre, flags=re.I)
    titre = re.sub(r'[<>:"/\\|?*\x00-\x1f]', ' ', titre)
    titre = re.sub(r'\.(wmv|mp4|mp3|mkv|avi|mov|webm|m4a)$', '', titre.strip(), flags=re.I)
    return re.sub(r'\s+', ' ', titre).strip(' .-_')[:100].strip(' .') or 'Sans titre'


class Silence:
    def debug(self, _): pass
    info = warning = error = debug


def youtube(lien, telecharger=True, **options):
    from yt_dlp import YoutubeDL
    with YoutubeDL({'quiet': True, 'no_warnings': True, 'noprogress': True, 'logger': Silence(),
                    'fixup': 'never', 'noplaylist': True, 'cachedir': False, **options}) as outil:
        return outil.extract_info(lien, download=telecharger)


def videos(liens):
    """Les vidéos à télécharger, chacune une fois, pour un ou plusieurs liens séparés par des espaces."""
    trouvees = [video for lien in liens.split() for video in videos_du_lien(lien)]
    if not trouvees:
        raise Souci('Ce n’est pas un lien YouTube.')
    return list(dict.fromkeys(trouvees))


def videos_du_lien(lien):
    """Une vidéo, ou celles d'une playlist (50 au plus)."""
    adresse = urlparse(lien)
    if adresse.scheme != 'https' or (adresse.hostname or '') not in SITES:
        raise Souci('Ce n’est pas un lien YouTube.')
    if adresse.path != '/playlist' or not parse_qs(adresse.query).get('list'):
        return [lien]
    liste = youtube(lien, False, extract_flat=True, noplaylist=False, playlistend=50)
    return [f'https://youtu.be/{v["id"]}' for v in liste.get('entries') or [] if v]


def telecharger(lien, dossier):
    from yt_dlp.utils import DownloadError
    for essai in range(1, ESSAIS + 1):
        try:
            # « visionos » : le seul accès qui donne le son sans moteur JavaScript.
            return youtube(lien, format='bestaudio[ext=m4a]', outtmpl=str(dossier / 'source.m4a'), overwrites=True,
                           extractor_args={'youtube': {'player_client': ['visionos']}})
        except DownloadError as erreur:
            texte = re.sub(r'\x1b\[[0-9;]*m', '', str(erreur))
            if 'confirm your age' in texte:
                raise Souci('YouTube demande l’âge pour cette vidéo. Essaie une autre vidéo du même son.')
            if not re.search(r'403|timed out|timeout|reset|Temporary|Incomplete|resolve|Remote end', texte, re.I):
                raise Souci('YouTube refuse cette vidéo : ' + re.sub(r'^ERROR: (\[[^\]]+\] [\w-]+: )?', '', texte)[:200])
        if essai < ESSAIS:
            dire(f'YouTube a refusé, nouvel essai ({essai + 1} sur {ESSAIS})…')
            time.sleep(2)
    raise Souci('YouTube refuse pour le moment. Réessaie plus tard, ou lance la mise à jour :\npython ~/Documents/ma_musique.py maj')


def pochette(info, dossier):
    for taille in ('maxresdefault', 'sddefault', 'hqdefault'):
        try:
            with ouvrir(f'https://i.ytimg.com/vi/{info["id"]}/{taille}.jpg', 20) as reponse:
                octets = reponse.read()
            if octets[:2] == b'\xff\xd8':
                (dossier / 'pochette.jpg').write_bytes(octets)
                return dossier / 'pochette.jpg'
        except OSError:
            pass
    return None


def lisible(fichier):
    """Vrai si le fichier est d'un seul tenant : en morceaux (« moof »), l'iPhone double sa durée."""
    if not fichier.exists():
        return False
    blocs, octets, debut = set(), fichier.read_bytes(), 0
    while debut + 8 <= len(octets):
        taille = int.from_bytes(octets[debut:debut + 4], 'big')
        if taille == 1:
            taille = int.from_bytes(octets[debut + 8:debut + 16], 'big')
        blocs.add(octets[debut + 4:debut + 8])
        if taille < 8:
            break
        debut += taille
    return {b'moov', b'mdat'} <= blocs and b'moof' not in blocs


def preparer(info, titre, dossier):
    """Répare la durée, met au même volume que les autres et ajoute artiste, album et pochette."""
    source, cible, image = dossier / 'source.m4a', dossier / 'pret.m4a', pochette(info, dossier)
    artistes = info.get('artists') or [info.get('artist') or info.get('uploader') or '']
    textes = ['-metadata', f'title={titre}', '-metadata', f'artist={", ".join(a for a in artistes if a)}',
              '-metadata', f'album={info.get("album") or ""}']
    volume = ['-af', 'loudnorm=I=-14:TP=-1.5:LRA=11', '-c:a', 'aac', '-b:a', '160k', '-ar', '44100']
    avec_image = ['-i', str(image)], ['-map', '1:v:0', '-c:v', 'copy', '-disposition:v', 'attached_pic']
    # Du mieux au minimum : si ffmpeg ne sait pas tout faire ici, on garde au moins la bonne durée.
    recettes = [(volume, True, ''), (volume, False, 'sans pochette'),
                (['-c:a', 'copy'], True, 'volume non réglé'), (['-c:a', 'copy'], False, 'volume non réglé, sans pochette')]
    erreur = ''
    for son, veut_image, manque in recettes:
        if veut_image and not image:
            continue
        entree, sortie = avec_image if veut_image else ([], [])
        cible.unlink(missing_ok=True)
        try:
            resultat = subprocess.run(
                ['ffmpeg', '-nostdin', '-v', 'error', '-y', '-i', str(source), *entree, '-map', '0:a:0', *sortie,
                 *textes, *son, '-movflags', '+faststart', str(cible)],
                stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)
        except OSError as souci:
            erreur = str(souci)
            break
        if resultat.returncode == 0 and lisible(cible):
            if manque:
                dire(f'({manque})')
            return cible
        erreur = resultat.stderr.decode('utf-8', 'replace').strip()[-300:]
    raise Souci(f'La musique n’a pas pu être préparée : {erreur or "ffmpeg ne répond pas"}')


def ajouter(lien, playlist):
    debut = time.time()
    with tempfile.TemporaryDirectory() as dossier:
        dossier = Path(dossier)
        dire('Téléchargement…')
        info = telecharger(lien, dossier)
        titre = propre(info.get('title') or '')
        dire(f'{titre}\nPréparation du son…')
        octets = preparer(info, titre, dossier).read_bytes()
    if len(octets) > TAILLE_MAX:
        raise Souci('Cette vidéo est trop longue.')
    dire('Envoi vers l’appli…')
    envoyer(titre, octets, playlist)
    dire(f'Prêt en {time.time() - debut:.0f} secondes.')


# ---------- Départ ----------

def mettre_a_jour():
    with ouvrir(ICI) as reponse:
        texte = reponse.read()
    compile(texte, 'ma_musique.py', 'exec')   # n'enregistre pas un fichier abîmé
    Path(__file__).write_bytes(texte)
    dire('Programme à jour. Mise à jour de yt-dlp…')
    sys.argv = ['pip', 'install', '--user', '--upgrade', '--disable-pip-version-check', 'yt-dlp']
    runpy.run_module('pip', run_name='__main__')


def lire_arguments(arguments):
    """« LIEN PLAYLIST », ou un seul mot codé envoyé par l'appli (sans espace ni guillemet)."""
    if len(arguments) == 1 and not arguments[0].startswith('http'):
        try:
            code = arguments[0]
            demande = json.loads(base64.urlsafe_b64decode(code + '=' * (-len(code) % 4)))
            return str(demande['lien']).strip(), str(demande.get('playlist') or '')[:60]
        except (ValueError, KeyError, TypeError):
            raise Souci('Ce n’est pas un lien YouTube.')
    return arguments[0].strip(), ' '.join(arguments[1:])[:60]


def principal(arguments):
    if not arguments:
        return dire(__doc__)
    if arguments[0] == 'cle':
        return enregistrer_cle()
    if arguments[0] == 'maj':
        return mettre_a_jour()
    lien, playlist = lire_arguments(arguments)
    github('')   # clé absente ou refusée : inutile de télécharger pour rien
    liste, ratees = videos(lien), 0
    for n, video in enumerate(liste, 1):
        if len(liste) > 1:
            dire(f'\n— {n} sur {len(liste)} —')
        try:
            ajouter(video, playlist)
        except Souci as souci:
            if len(liste) == 1:
                raise
            ratees += 1
            dire(f'Raté : {souci}')
    if ratees:
        dire(f'\n{ratees} musique(s) ratée(s).')
    if ratees < len(liste):
        dire('\nC’EST BON ! Retourne dans Ma Musique : le son arrive.')


if __name__ == '__main__':
    try:
        principal(sys.argv[1:])
    except Souci as souci:
        dire(f'\nRATÉ. {souci}')
        sys.exit(1)
    except urllib.error.HTTPError as erreur:
        dire('\nRATÉ. ' + ('La clé GitHub est refusée ou expirée. Remets-la avec :\npython ~/Documents/ma_musique.py cle'
                          if erreur.code in (401, 403, 404) else f'GitHub ne répond pas bien (erreur {erreur.code}). Réessaie.'))
        sys.exit(1)
    except (urllib.error.URLError, TimeoutError, ConnectionError):
        dire('\nRATÉ. Pas d’internet ?')
        sys.exit(1)
