import 'dart:async';
import 'dart:io';
import 'dart:math';
import 'dart:typed_data';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:path_provider/path_provider.dart';
import 'package:share_plus/share_plus.dart';

import '../api.dart';
import '../detecteur.dart';
import '../mesures_natives.dart';
import '../reglages.dart';

/// Banc de mesure embarqué (créneau du jury) : entrée 640 × 640, lot 1, 30 images de test jamais vues.
/// Latence p50/p95 (pré-traitement + inférence + post-traitement, comme l'application la vit), FPS, RAM,
/// puissance et énergie par image (batterie), température, taille du modèle. Export CSV.
class EcranMesures extends StatefulWidget {
  const EcranMesures({super.key});
  @override
  State<EcranMesures> createState() => _EcranMesuresState();
}

class _EcranMesuresState extends State<EcranMesures> {
  int _iterations = 100;
  bool _enCours = false;
  double _avancement = 0;
  String? _info;
  Map<String, dynamic>? _res;
  final List<Map<String, dynamic>> _historique = [];
  File? _csv;

  Future<List<Uint8List>> _images() async {
    final manifeste = await AssetManifest.loadFromAssetBundle(rootBundle);
    final noms = manifeste.listAssets().where((a) => a.startsWith('assets/bench/')).toList()..sort();
    return [for (final n in noms) (await rootBundle.load(n)).buffer.asUint8List()];
  }

  double _centile(List<double> v, double p) {
    final s = [...v]..sort();
    final k = (p / 100) * (s.length - 1);
    final b = k.floor(), h = min(b + 1, s.length - 1);
    return s[b] + (s[h] - s[b]) * (k - b);
  }

  Future<void> _lancer() async {
    final r = Reglages.instance;
    setState(() {
      _enCours = true;
      _avancement = 0;
      _info = 'Chargement du modèle ${r.modele} (${r.gpu ? 'GPU' : 'CPU'})…';
      _res = null;
    });
    final bat0 = await MesuresNatives.batterie();
    if (bat0['en_charge'] == true) {
      setState(() => _info = 'Attention : le téléphone est en charge, la mesure d\'énergie sera fausse. Débranchez-le.');
      await Future.delayed(const Duration(seconds: 2));
    }
    final echantillons = <Map<String, dynamic>>[];
    Timer? capteur;
    try {
      final imgs = await _images();
      if (imgs.isEmpty) throw Exception('Aucune image dans assets/bench/');
      await Detecteur.obtenir();
      setState(() => _info = 'Chauffe (10 images)…');
      for (var i = 0; i < 10; i++) {
        await Detecteur.detecter(imgs[i % imgs.length]);
      }
      // Capteurs toutes les 500 ms pendant la mesure
      capteur = Timer.periodic(const Duration(milliseconds: 500), (_) async {
        final b = await MesuresNatives.batterie();
        final m = await MesuresNatives.memoireMo();
        echantillons.add({...b, 'ram_mo': m});
      });
      final lat = <double>[];
      final debut = DateTime.now();
      for (var i = 0; i < _iterations; i++) {
        final c = Stopwatch()..start();
        await Detecteur.detecter(imgs[i % imgs.length]);
        c.stop();
        lat.add(c.elapsedMicroseconds / 1000);
        if (i % 5 == 0 && mounted) {
          setState(() {
            _avancement = (i + 1) / _iterations;
            _info = 'Image ${i + 1} / $_iterations · ${lat.last.toStringAsFixed(1)} ms';
          });
        }
      }
      final dureeS = DateTime.now().difference(debut).inMilliseconds / 1000;
      capteur.cancel();
      final bat1 = await MesuresNatives.batterie();
      final puissances = echantillons.map((e) => (e['puissance_w'] as num?)?.toDouble() ?? 0).where((p) => p > 0).toList();
      final ram = echantillons.map((e) => (e['ram_mo'] as num?)?.toDouble() ?? 0).fold<double>(0, max);
      final moyMs = lat.reduce((a, b) => a + b) / lat.length;
      final puissance = puissances.isEmpty ? null : puissances.reduce((a, b) => a + b) / puissances.length;
      final taille = (await rootBundle.load(Modeles.chemins[r.modele]!)).lengthInBytes / 1e6;
      final res = <String, dynamic>{
        'modele': r.modele,
        'accelerateur': r.gpu ? 'GPU (repli CPU automatique)' : 'CPU',
        'entree': '640x640, lot 1',
        'iterations': _iterations,
        'latence_p50_ms': _centile(lat, 50),
        'latence_p95_ms': _centile(lat, 95),
        'latence_moy_ms': moyMs,
        'fps': 1000 / moyMs,
        'debit_fps': _iterations / dureeS,
        'ram_pic_mo': ram,
        'puissance_w': puissance,
        'energie_j_par_image': puissance == null ? null : puissance * moyMs / 1000,
        'temp_debut_c': bat0['temperature_c'],
        'temp_fin_c': bat1['temperature_c'],
        'marge_thermique': bat1['marge_thermique'],
        'taille_mo': taille,
        'map50_95_pc': Modeles.map5095[r.modele],
        'latences': lat,
      };
      _csv = await _ecrireCsv(res);
      setState(() {
        _res = res;
        _historique.insert(0, res);
        _info = 'Mesure terminée. CSV : ${_csv!.path}';
      });
      // Les chiffres apparaissent aussi dans la plateforme (panneau Drone)
      Api.telemetrie(lat: 33.893, lon: 10.11, phase: 'Banc de mesure ${r.modele}', perf: {
        'latence_ms': res['latence_p50_ms'] as double,
        'fps': double.parse((res['fps'] as double).toStringAsFixed(1)),
        'ram_mo': ram,
        'puissance_w': puissance ?? 0,
        'energie_j_par_image': (res['energie_j_par_image'] as double?) ?? 0,
        'taille_modele_mo': taille,
      }).catchError((_) {});
    } catch (e) {
      capteur?.cancel();
      setState(() => _info = 'Erreur : $e');
    }
    setState(() => _enCours = false);
  }

  Future<File> _ecrireCsv(Map<String, dynamic> res) async {
    final dir = await getApplicationDocumentsDirectory();
    final t = DateTime.now().toIso8601String().replaceAll(':', '-').substring(0, 19);
    final f = File('${dir.path}/mesures_${res['modele']}_$t.csv');
    final b = StringBuffer('cle,valeur\n');
    res.forEach((k, v) {
      if (k != 'latences') b.writeln('$k,${v is double ? v.toStringAsFixed(3) : v}');
    });
    b.writeln('\niteration,latence_ms');
    final lat = res['latences'] as List<double>;
    for (var i = 0; i < lat.length; i++) {
      b.writeln('${i + 1},${lat[i].toStringAsFixed(3)}');
    }
    return f.writeAsString(b.toString());
  }

  String _n(dynamic v, [int d = 1, String u = '']) => v == null ? '—' : '${(v as num).toStringAsFixed(d)}$u';

  @override
  Widget build(BuildContext context) {
    final t = Theme.of(context).textTheme;
    final r = Reglages.instance;
    final res = _res;
    return ListView(padding: const EdgeInsets.all(16), children: [
      Text('Mesures embarquées', style: t.headlineSmall),
      Text('Modèle ${r.modele} · ${Modeles.descriptions[r.modele]} · ${r.gpu ? 'GPU' : 'CPU'} (changer dans Réglages)', style: t.bodySmall),
      const SizedBox(height: 12),
      Row(children: [
        const Text('Images : '),
        DropdownButton<int>(
          value: _iterations,
          items: const [50, 100, 300].map((n) => DropdownMenuItem(value: n, child: Text('$n'))).toList(),
          onChanged: _enCours ? null : (v) => setState(() => _iterations = v!),
        ),
        const Spacer(),
        FilledButton.icon(onPressed: _enCours ? null : _lancer, icon: const Icon(Icons.play_arrow), label: const Text('Lancer la mesure')),
      ]),
      const Text('Avant de mesurer : chargeur débranché, écran allumé, Wi-Fi activé, téléphone à température ambiante.'),
      if (_enCours) Padding(padding: const EdgeInsets.only(top: 10), child: LinearProgressIndicator(value: _avancement)),
      if (_info != null) Padding(padding: const EdgeInsets.only(top: 8), child: Text(_info!, style: t.bodySmall)),
      if (res != null) ...[
        const SizedBox(height: 12),
        Card(
          child: Padding(
            padding: const EdgeInsets.all(12),
            child: Table(columnWidths: const {0: FlexColumnWidth(1.4), 1: FlexColumnWidth(1)}, children: [
              _l('Latence p50', _n(res['latence_p50_ms'], 1, ' ms')),
              _l('Latence p95', _n(res['latence_p95_ms'], 1, ' ms')),
              _l('FPS (1 / latence moyenne)', _n(res['fps'])),
              _l('Débit mesuré', _n(res['debit_fps'], 1, ' img/s')),
              _l('RAM (pic du processus)', _n(res['ram_pic_mo'], 0, ' Mo')),
              _l('Puissance moyenne', _n(res['puissance_w'], 2, ' W')),
              _l('Énergie par image', _n(res['energie_j_par_image'], 3, ' J')),
              _l('Température batterie', '${_n(res['temp_debut_c'])} → ${_n(res['temp_fin_c'], 1, ' °C')}'),
              _l('Marge thermique (Android)', _n(res['marge_thermique'], 2)),
              _l('Taille du modèle', _n(res['taille_mo'], 1, ' Mo')),
              _l('mAP50-95 (test, mesuré sur PC)', _n(res['map50_95_pc'], 4)),
            ]),
          ),
        ),
        if (_csv != null)
          OutlinedButton.icon(
            onPressed: () => Share.shareXFiles([XFile(_csv!.path)], text: 'Mesures PosidoniaGuard ${res['modele']}'),
            icon: const Icon(Icons.share),
            label: const Text('Partager le CSV'),
          ),
      ],
      if (_historique.length > 1) ...[
        const SizedBox(height: 16),
        Text('Comparaison des mesures de cette session', style: t.titleMedium),
        for (final h in _historique)
          ListTile(
            dense: true,
            title: Text('${h['modele']} · ${h['accelerateur']}'),
            subtitle: Text('p50 ${_n(h['latence_p50_ms'], 1, ' ms')} · p95 ${_n(h['latence_p95_ms'], 1, ' ms')} · '
                '${_n(h['fps'])} FPS · ${_n(h['energie_j_par_image'], 3, ' J/img')}'),
          ),
      ],
      const SizedBox(height: 12),
      Text('La puissance vient du courant et de la tension de la batterie (BatteryManager). Selon les téléphones, '
          'le courant est en µA ou en mA : la conversion est faite automatiquement, à vérifier une fois avec un wattmètre USB.',
          style: t.bodySmall),
    ]);
  }

  TableRow _l(String a, String b) => TableRow(children: [
        Padding(padding: const EdgeInsets.symmetric(vertical: 4), child: Text(a)),
        Padding(
            padding: const EdgeInsets.symmetric(vertical: 4),
            child: Text(b, textAlign: TextAlign.right, style: const TextStyle(fontWeight: FontWeight.w600))),
      ]);
}
