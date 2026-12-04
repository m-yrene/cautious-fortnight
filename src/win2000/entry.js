// Windows 2000 edition entry: the same game (main.js), plus the desktop shell around it.
import '../main.js';
import { installShell } from './shell.js';
installShell(window.__partyline);
