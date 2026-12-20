"""Fait démarrer le programme « Ma Musique » avec Windows, et le lance tout de suite.

    python installer.py            installe
    python installer.py --retirer  n'est plus lancé au démarrage
"""
import os
import subprocess
import sys
from pathlib import Path

raccourci = Path(os.environ['APPDATA']) / 'Microsoft/Windows/Start Menu/Programs/Startup/Ma Musique.cmd'
programme = Path(__file__).with_name('recepteur.py').resolve()
pythonw = Path(sys.executable).with_name('pythonw.exe')

if '--retirer' in sys.argv:
    raccourci.unlink(missing_ok=True)
    print('Retiré du démarrage de Windows.')
else:
    raccourci.write_text(f'@echo off\nstart "" "{pythonw}" "{programme}"\n', encoding='mbcs')
    subprocess.Popen([str(pythonw), str(programme)], creationflags=subprocess.DETACHED_PROCESS)
    print(f'Installé : {raccourci}')
