Fait une extension chrome qui s'active quand je visite une page de Doctolib.

Parse la page doctolib et pour chaque docteur, ça capture ses infos : 
(nom complet, href, proféssion, adresse, code postal, secteur ou conventioné et date du premier rendez-vous disponible)

À chaque fois qu'on scrapp un médecin, on l'ajoute au chrome storage avec la date du jour scrappé.

Il y a aussi un panel à droite de lécran qui synthétise toutes les infos de chrome storage.
Ce panel à trois bouttons : rafraichir pour oublier tous et relancer un scrap de la page, fermer pour fermer le panel et exporter pour exporter les infos dans un fichier csv.

Puis il y a le tableau des médecins qu'on a scrappé. Avec autant de colonne que d'infos. 
Dans la colonne du nom, il y a le href qui nous envoie sur sa page dans un nouvelle onglet.
Les cases de dates sont clickable, et ça les colore en vert, puis en rouge, puis de nouveau en blanc.

Puis en dessous du tableau, il y a un filtre par secteur ou conventioné. 
Et il y a un autre filtre par code postal.
Et un autre filtre par profession.


---
v2

Ajoute un boutton pour scroller toute la page (pour permettre de loader toutes les cartes médecins).

Ajoute un boutton pour effacer tous les médecins du chrome storage.

Corrige le fixme dans le code pour le boutton rafraichir dtlb-refresh

Le panel de driote doit être en dark mode en fait.

L'ordre des colonnes est la suiavnte : 
Nom, Prochain RDV, Secteur, Code Postal, Adresse, Profession, Date scrape

Retire le code postal de l'adresse. 

Si on clique sur l'adresse, ça ouvre une nouvelle onglet avec google maps à l'adresse complète et l'itinéraire vers l'adresse à vélo depuis la maison.

Le panel on peut chnager sa taille en slidant sur le bord.

Si on clique sur la case profession, ça ouvre un nouvel onglet avec une recherche google sur le nom complet du médecin. Et l'extension cherche la note du medecin sur les résultat google à droite. Puis affiche la note et le nombre d'avis dans la colonne de la profession (en l'ayant stocké dans le chrome storage).