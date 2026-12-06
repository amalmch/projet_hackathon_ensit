import 'package:flutter/material.dart';
import 'package:ultralytics_yolo/ultralytics_yolo.dart';

import '../detecteur.dart';
import '../reglages.dart';

/// Caméra en direct : le YOLO tourne sur le téléphone, la boîte s'affiche sur l'image,
/// et l'espèce affichée est le vote des 10 dernières images (pour que l'étiquette ne clignote pas).
class EcranCamera extends StatefulWidget {
  const EcranCamera({super.key});
  @override
  State<EcranCamera> createState() => _EcranCameraState();
}

class _EcranCameraState extends State<EcranCamera> {
  final _recents = <String>[];
  String _espece = 'aucune';
  double _conf = 0;
  double _fps = 0, _inference = 0;
  String? _erreur;

  void _resultats(List<YOLOResult> res) {
    var nom = 'aucune';
    var conf = 0.0;
    if (res.isNotEmpty) {
      final meilleur = res.reduce((a, b) => a.confidence >= b.confidence ? a : b);
      nom = nomClasse(meilleur.className);
      conf = meilleur.confidence;
    }
    _recents.add(nom);
    if (_recents.length > 10) _recents.removeAt(0);
    final compte = <String, int>{};
    for (final n in _recents) {
      compte[n] = (compte[n] ?? 0) + 1;
    }
    final vote = compte.entries.reduce((a, b) => a.value >= b.value ? a : b).key;
    if (mounted) setState(() {
      _espece = vote;
      _conf = conf;
    });
  }

  @override
  Widget build(BuildContext context) {
    final r = Reglages.instance;
    final couleur = _espece == 'posidonie'
        ? const Color(0xFF0E8A45)
        : _espece == 'cymodocee'
            ? const Color(0xFF6DBE45)
            : Colors.black87;
    return Stack(children: [
      Positioned.fill(
        child: YOLOView(
          modelPath: Modeles.chemins[r.modele]!,
          task: YOLOTask.detect,
          confidenceThreshold: r.seuil,
          useGpu: r.gpu,
          onResult: _resultats,
          onPerformanceMetrics: (m) {
            if (mounted) setState(() {
              _fps = m.fps;
              _inference = m.inferenceMs;
            });
          },
          onModelError: (e, chemin, tache) {
            if (mounted) setState(() => _erreur = 'Modèle non chargé ($chemin) : $e');
          },
        ),
      ),
      Positioned(
        top: 12,
        left: 12,
        child: _Pastille('${r.modele} · ${_fps.toStringAsFixed(1)} FPS · ${_inference.toStringAsFixed(0)} ms'),
      ),
      if (_erreur != null) Positioned(top: 52, left: 12, right: 12, child: _Pastille(_erreur!, rouge: true)),
      Positioned(
        left: 16,
        right: 16,
        bottom: 24,
        child: Container(
          padding: const EdgeInsets.symmetric(vertical: 14, horizontal: 16),
          decoration: BoxDecoration(color: couleur.withOpacity(0.92), borderRadius: BorderRadius.circular(14)),
          child: Text(
            _espece == 'aucune' ? 'Aucune herbe détectée' : '${libelle(_espece)} · ${(_conf * 100).round()} %',
            textAlign: TextAlign.center,
            style: const TextStyle(color: Colors.white, fontSize: 24, fontWeight: FontWeight.w700),
          ),
        ),
      ),
    ]);
  }
}

class _Pastille extends StatelessWidget {
  final String texte;
  final bool rouge;
  const _Pastille(this.texte, {this.rouge = false});
  @override
  Widget build(BuildContext context) => Container(
        padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 6),
        decoration: BoxDecoration(
            color: rouge ? Colors.red.shade700 : Colors.black54, borderRadius: BorderRadius.circular(20)),
        child: Text(texte, style: const TextStyle(color: Colors.white, fontSize: 13)),
      );
}
