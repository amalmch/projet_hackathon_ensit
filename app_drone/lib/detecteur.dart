import 'dart:typed_data';
import 'dart:ui' as ui;

import 'package:ultralytics_yolo/ultralytics_yolo.dart';

import 'reglages.dart';

/// Une détection prête pour l'API : {classe, conf, box:[x1,y1,x2,y2] en pixels, etat?}.
class Detection {
  final String classe;
  final double conf;
  final List<int> box;
  Detection(this.classe, this.conf, this.box);

  Map<String, dynamic> versApi({String? etat}) => {
        'classe': classe,
        'conf': double.parse(conf.toStringAsFixed(3)),
        'box': box,
        if (etat != null) 'etat': etat,
      };
}

/// Normalise les noms de classes (« posidonie » / « cymodocee »).
String nomClasse(String brut) {
  final s = brut.toLowerCase();
  if (s.contains('cymodoc')) return 'cymodocee';
  if (s.contains('posidon')) return 'posidonie';
  return brut;
}

String libelle(String classe) =>
    classe == 'posidonie' ? 'Posidonie' : classe == 'cymodocee' ? 'Cymodocée' : 'Aucune herbe détectée';

/// YOLO sur une image fixe (missions et banc de mesure). Un seul modèle chargé à la fois.
class Detecteur {
  static YOLO? _yolo;
  static String? _charge;

  static Future<YOLO> obtenir() async {
    final r = Reglages.instance;
    final cle = '${r.modele}|${r.gpu}';
    if (_yolo != null && _charge == cle) return _yolo!;
    await _yolo?.dispose();
    final y = YOLO(modelPath: Modeles.chemins[r.modele]!, task: YOLOTask.detect, useGpu: r.gpu);
    final ok = await y.loadModel();
    if (!ok) throw Exception('Impossible de charger ${Modeles.chemins[r.modele]}');
    _yolo = y;
    _charge = cle;
    return y;
  }

  static Future<void> liberer() async {
    await _yolo?.dispose();
    _yolo = null;
    _charge = null;
  }

  /// Détecte sur une image et renvoie les boîtes en pixels de CETTE image (via les coordonnées normalisées).
  static Future<List<Detection>> detecter(Uint8List octets, {double? seuil}) async {
    final y = await obtenir();
    final res = await y.predict(octets, confidenceThreshold: seuil ?? Reglages.instance.seuil);
    final dims = await tailleImage(octets);
    final liste = (res['detections'] as List?) ?? const [];
    final sortie = <Detection>[];
    for (final d in liste) {
      final r = YOLOResult.fromMap(d as Map);
      final n = r.normalizedBox;
      final utiliseNorm = n.width > 0 && n.height > 0 && n.right <= 1.01;
      final x1 = utiliseNorm ? n.left * dims.width : r.boundingBox.left;
      final y1 = utiliseNorm ? n.top * dims.height : r.boundingBox.top;
      final x2 = utiliseNorm ? n.right * dims.width : r.boundingBox.right;
      final y2 = utiliseNorm ? n.bottom * dims.height : r.boundingBox.bottom;
      sortie.add(Detection(nomClasse(r.className), r.confidence, [x1.round(), y1.round(), x2.round(), y2.round()]));
    }
    sortie.sort((a, b) => b.conf.compareTo(a.conf));
    return sortie;
  }

  static Future<ui.Size> tailleImage(Uint8List octets) async {
    final codec = await ui.instantiateImageCodec(octets);
    final f = await codec.getNextFrame();
    final s = ui.Size(f.image.width.toDouble(), f.image.height.toDouble());
    f.image.dispose();
    return s;
  }
}
