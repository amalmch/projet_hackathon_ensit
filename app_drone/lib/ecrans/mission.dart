import 'dart:typed_data';

import 'package:flutter/material.dart';
import 'package:geolocator/geolocator.dart';
import 'package:image_picker/image_picker.dart';

import '../api.dart';
import '../detecteur.dart';
import '../reglages.dart';

/// Mission décidée par l'agent Mission (n8n) : le téléphone va de point en point, prend une photo à chaque point,
/// détecte les herbes en local (YOLO), puis envoie photo + position + boîtes à l'API d'analyse.
class EcranMission extends StatefulWidget {
  const EcranMission({super.key});
  @override
  State<EcranMission> createState() => _EcranMissionState();
}

class _EcranMissionState extends State<EcranMission> {
  Map<String, dynamic>? _mission;
  int _point = 0;
  bool _occupe = false;
  String? _message;
  bool _erreur = false;

  Uint8List? _photo;
  List<Detection> _dets = [];
  int _latenceMs = 0;
  String? _etat; // « sain » / « infecte » : sortie du YOLO 2 (choisie à la main tant qu'il n'est pas prêt)
  Map<String, dynamic>? _resultat;

  List<dynamic> get _points => (_mission?['points'] as List?) ?? const [];
  Map<String, dynamic>? get _cible => _point < _points.length ? Map<String, dynamic>.from(_points[_point] as Map) : null;

  @override
  void initState() {
    super.initState();
    _actualiser();
  }

  void _dire(String m, {bool erreur = false}) => setState(() {
        _message = m;
        _erreur = erreur;
      });

  Future<void> _actualiser() async {
    setState(() => _occupe = true);
    try {
      final m = await Api.missionActive();
      setState(() {
        if (m?['id'] != _mission?['id']) {
          _point = 0;
          _resultat = null;
          _photo = null;
          _dets = [];
        }
        _mission = m;
      });
      _dire(m == null ? 'Aucune mission en cours. Lancez un scénario sur la plateforme, ou faites une analyse libre.' : 'Mission #${m['id']} reçue de l\'agent Mission.');
    } catch (e) {
      _dire('Plateforme injoignable (${Reglages.instance.api}). Vérifiez l\'adresse du PC dans Réglages et le Wi-Fi.', erreur: true);
    }
    setState(() => _occupe = false);
  }

  Future<void> _demarrer() async {
    final m = _mission;
    if (m == null) return;
    await Api.statutMission(m['id'] as int, 'en_cours').catchError((_) {});
    _dire('Mission #${m['id']} démarrée. Allez au point 1 et prenez la photo.');
    final c = _cible;
    if (c != null) {
      Api.telemetrie(lat: (c['lat'] as num).toDouble(), lon: (c['lon'] as num).toDouble(), phase: 'Vers ${c['nom']}').catchError((_) {});
    }
  }

  Future<({double lat, double lon, String source})> _position() async {
    final c = _cible;
    if (Reglages.instance.positionDeMission && c != null) {
      return (lat: (c['lat'] as num).toDouble(), lon: (c['lon'] as num).toDouble(), source: 'point de mission (démo)');
    }
    var perm = await Geolocator.checkPermission();
    if (perm == LocationPermission.denied) perm = await Geolocator.requestPermission();
    if (perm == LocationPermission.denied || perm == LocationPermission.deniedForever) {
      throw Exception('Autorisez la localisation pour envoyer la position GPS.');
    }
    final p = await Geolocator.getCurrentPosition(locationSettings: const LocationSettings(accuracy: LocationAccuracy.high));
    return (lat: p.latitude, lon: p.longitude, source: 'GPS (±${p.accuracy.toStringAsFixed(0)} m)');
  }

  Future<void> _prendre(ImageSource source) async {
    final f = await ImagePicker().pickImage(source: source, maxWidth: 1280, imageQuality: 88);
    if (f == null) return;
    final octets = await f.readAsBytes();
    setState(() {
      _occupe = true;
      _photo = octets;
      _resultat = null;
      _dets = [];
    });
    try {
      final chrono = Stopwatch()..start();
      final d = await Detecteur.detecter(octets);
      chrono.stop();
      setState(() {
        _dets = d;
        _latenceMs = chrono.elapsedMilliseconds;
      });
      _dire(d.isEmpty
          ? 'Aucune herbe détectée (${_latenceMs} ms). Vous pouvez quand même envoyer : la zone sera notée « fond nu ».'
          : '${d.length} détection(s) en ${_latenceMs} ms. Choisissez l\'état puis envoyez.');
    } catch (e) {
      _dire('Détection impossible : $e', erreur: true);
    }
    setState(() => _occupe = false);
  }

  Future<void> _envoyer() async {
    final photo = _photo;
    if (photo == null) return;
    setState(() => _occupe = true);
    try {
      final pos = await _position();
      final c = _cible;
      final r = await Api.analyser(
        image: photo,
        lat: pos.lat,
        lon: pos.lon,
        detections: _dets.map((d) => d.versApi(etat: _etat)).toList(),
        zoneId: c?['zone_id'] as int?,
        zoneNom: c?['nom'] as String?,
      );
      setState(() => _resultat = r);
      _dire('Analyse reçue (position : ${pos.source}). Les agents ont été prévenus.');
      Api.telemetrie(lat: pos.lat, lon: pos.lon, altM: -2, phase: 'Analyse · ${r['zone']?['nom'] ?? 'zone'}').catchError((_) {});
    } catch (e) {
      _dire('$e', erreur: true);
    }
    setState(() => _occupe = false);
  }

  Future<void> _suivant() async {
    setState(() {
      _point++;
      _photo = null;
      _dets = [];
      _resultat = null;
      _etat = null;
    });
    final c = _cible;
    if (c == null) {
      await _terminer();
    } else {
      _dire('Point ${_point + 1} / ${_points.length} : ${c['nom']}.');
      Api.telemetrie(lat: (c['lat'] as num).toDouble(), lon: (c['lon'] as num).toDouble(), phase: 'Vers ${c['nom']}').catchError((_) {});
    }
  }

  Future<void> _terminer() async {
    final m = _mission;
    if (m != null) await Api.statutMission(m['id'] as int, 'terminee').catchError((_) {});
    _dire('Mission terminée. Retour à la base.');
    await Future.delayed(const Duration(milliseconds: 600));
    await _actualiser();
  }

  @override
  Widget build(BuildContext context) {
    final t = Theme.of(context).textTheme;
    final c = _cible;
    return RefreshIndicator(
      onRefresh: _actualiser,
      child: ListView(padding: const EdgeInsets.all(16), children: [
        Row(children: [
          Expanded(child: Text('Mission du drone', style: t.headlineSmall)),
          IconButton(onPressed: _occupe ? null : _actualiser, icon: const Icon(Icons.refresh), tooltip: 'Actualiser'),
        ]),
        if (_message != null)
          Card(
            color: _erreur ? Colors.red.shade50 : Colors.teal.shade50,
            child: Padding(padding: const EdgeInsets.all(12), child: Text(_message!)),
          ),
        if (_occupe) const LinearProgressIndicator(),
        const SizedBox(height: 8),
        if (_mission != null) ...[
          Text('Mission #${_mission!['id']} · ${_mission!['type']}', style: t.titleMedium),
          if ((_mission!['raison'] ?? '').toString().isNotEmpty)
            Text('${_mission!['raison']}', style: t.bodySmall),
          const SizedBox(height: 8),
          for (var i = 0; i < _points.length; i++)
            ListTile(
              dense: true,
              leading: CircleAvatar(
                radius: 13,
                backgroundColor: i < _point ? Colors.green : i == _point ? Colors.teal : Colors.grey.shade300,
                child: Text('${i + 1}', style: const TextStyle(fontSize: 12, color: Colors.white)),
              ),
              title: Text('${(_points[i] as Map)['nom']}'),
              subtitle: Text('${((_points[i] as Map)['lat'] as num).toStringAsFixed(5)}° N, '
                  '${((_points[i] as Map)['lon'] as num).toStringAsFixed(5)}° E · ${(_points[i] as Map)['action'] ?? ''}'),
            ),
          if (_mission!['statut'] == 'planifiee')
            FilledButton.icon(onPressed: _demarrer, icon: const Icon(Icons.play_arrow), label: const Text('Démarrer la mission')),
          const Divider(height: 28),
          Text(c != null ? 'Point ${_point + 1} : ${c['nom']}' : 'Tous les points sont faits', style: t.titleMedium),
        ] else
          Text('Analyse libre (position GPS du téléphone)', style: t.titleMedium),
        const SizedBox(height: 8),
        Wrap(spacing: 8, runSpacing: 8, children: [
          FilledButton.icon(
              onPressed: _occupe ? null : () => _prendre(ImageSource.camera),
              icon: const Icon(Icons.photo_camera),
              label: const Text('Prendre la photo')),
          OutlinedButton.icon(
              onPressed: _occupe ? null : () => _prendre(ImageSource.gallery),
              icon: const Icon(Icons.photo_library),
              label: const Text('Photo de la galerie')),
        ]),
        if (_photo != null) ...[
          const SizedBox(height: 12),
          _PhotoAnnotee(photo: _photo!, dets: _dets),
          const SizedBox(height: 8),
          for (final d in _dets.take(6))
            Text('• ${libelle(d.classe)} · ${(d.conf * 100).round()} %', style: t.bodyMedium),
          const SizedBox(height: 10),
          Text('État des herbes (YOLO 2)', style: t.titleSmall),
          Text('Le YOLO « sain / infecté » n\'est pas encore dans l\'application : choisissez à la main. '
              'Seules les herbes « infectées » passent dans le Transformer de gravité.', style: t.bodySmall),
          const SizedBox(height: 6),
          SegmentedButton<String?>(
            segments: const [
              ButtonSegment(value: null, label: Text('Inconnu')),
              ButtonSegment(value: 'sain', label: Text('Saines')),
              ButtonSegment(value: 'infecte', label: Text('Infectées')),
            ],
            selected: {_etat},
            onSelectionChanged: (s) => setState(() => _etat = s.first),
          ),
          const SizedBox(height: 10),
          FilledButton.icon(
              onPressed: _occupe ? null : _envoyer,
              icon: const Icon(Icons.cloud_upload),
              label: const Text('Envoyer à l\'analyse')),
        ],
        if (_resultat != null) _Resultat(_resultat!),
        if (_mission != null && _resultat != null) ...[
          const SizedBox(height: 8),
          FilledButton.tonalIcon(
              onPressed: _occupe ? null : _suivant,
              icon: const Icon(Icons.navigate_next),
              label: Text(_point + 1 < _points.length ? 'Point suivant' : 'Terminer la mission')),
        ],
        const SizedBox(height: 40),
      ]),
    );
  }
}

class _PhotoAnnotee extends StatelessWidget {
  final Uint8List photo;
  final List<Detection> dets;
  const _PhotoAnnotee({required this.photo, required this.dets});

  @override
  Widget build(BuildContext context) => FutureBuilder(
        future: Detecteur.tailleImage(photo),
        builder: (context, snap) {
          final s = snap.data;
          return ClipRRect(
            borderRadius: BorderRadius.circular(12),
            child: AspectRatio(
              aspectRatio: s == null ? 1 : s.width / s.height,
              child: Stack(fit: StackFit.expand, children: [
                Image.memory(photo, fit: BoxFit.fill),
                if (s != null) CustomPaint(painter: _Boites(dets, s)),
              ]),
            ),
          );
        },
      );
}

class _Boites extends CustomPainter {
  final List<Detection> dets;
  final Size image;
  _Boites(this.dets, this.image);
  @override
  void paint(Canvas canvas, Size size) {
    final kx = size.width / image.width, ky = size.height / image.height;
    for (final d in dets) {
      final c = d.classe == 'posidonie' ? const Color(0xFF16C060) : const Color(0xFFFF9A3C);
      final p = Paint()
        ..color = c
        ..style = PaintingStyle.stroke
        ..strokeWidth = 3;
      final r = Rect.fromLTRB(d.box[0] * kx, d.box[1] * ky, d.box[2] * kx, d.box[3] * ky);
      canvas.drawRect(r, p);
      final tp = TextPainter(
        text: TextSpan(
            text: ' ${libelle(d.classe)} ${(d.conf * 100).round()} % ',
            style: TextStyle(color: Colors.white, backgroundColor: c, fontSize: 13, fontWeight: FontWeight.w600)),
        textDirection: TextDirection.ltr,
      )..layout();
      tp.paint(canvas, Offset(r.left, (r.top - 18).clamp(0.0, size.height - 18).toDouble()));
    }
  }

  @override
  bool shouldRepaint(_Boites old) => old.dets != dets;
}

class _Resultat extends StatelessWidget {
  final Map<String, dynamic> r;
  const _Resultat(this.r);

  @override
  Widget build(BuildContext context) {
    final t = Theme.of(context).textTheme;
    final a = (r['analyse'] as Map?) ?? {};
    final inf = (a['infection'] as Map?) ?? {};
    final details = ((inf['details'] as List?) ?? []).map((d) => (d as Map)['affichage']).whereType<String>().toList();
    final comp = r['comparaison'] as Map?;
    final alertes = ((r['alertes'] as List?) ?? []).map((x) => (x as Map)['type']).toList();
    final img = (r['image_annotee'] as String?)?.split(RegExp(r'[\\/]')).last;
    return Card(
      margin: const EdgeInsets.only(top: 14),
      child: Padding(
        padding: const EdgeInsets.all(12),
        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Text('Résultat · ${r['zone']?['nom'] ?? ''}', style: t.titleMedium),
          const SizedBox(height: 6),
          if (img != null)
            ClipRRect(
              borderRadius: BorderRadius.circular(10),
              child: Image.network('${Reglages.instance.api}/images/$img', errorBuilder: (_, __, ___) => const SizedBox()),
            ),
          const SizedBox(height: 6),
          Text('${r['resume'] ?? ''}'),
          if (details.isNotEmpty) Text('Transformer : ${details.join(' ; ')}', style: t.bodyMedium),
          if (comp != null) Text('Évolution depuis la dernière photo : ${comp['evolution_pct']} % (${comp['tendance']})'),
          if (alertes.isNotEmpty)
            Padding(
              padding: const EdgeInsets.only(top: 6),
              child: Wrap(spacing: 6, children: [for (final x in alertes) Chip(label: Text('$x'))]),
            ),
        ]),
      ),
    );
  }
}
