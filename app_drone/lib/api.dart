import 'dart:convert';
import 'dart:typed_data';

import 'package:http/http.dart' as http;

import 'reglages.dart';

/// Appels vers la plateforme : API d'analyse (Firas, port 8100) et serveur du jumeau (Amal, port 8000).
class Api {
  static Reglages get r => Reglages.instance;
  static const _delai = Duration(seconds: 25);

  static Future<Map<String, dynamic>> sante() async {
    final rep = await http.get(Uri.parse('${r.api}/sante')).timeout(const Duration(seconds: 5));
    return jsonDecode(utf8.decode(rep.bodyBytes)) as Map<String, dynamic>;
  }

  /// Mission en cours décidée par l'agent Mission (n8n), ou null.
  static Future<Map<String, dynamic>?> missionActive() async {
    final rep = await http.get(Uri.parse('${r.api}/missions/active')).timeout(const Duration(seconds: 8));
    if (rep.statusCode != 200) throw Exception('API ${rep.statusCode}');
    final corps = utf8.decode(rep.bodyBytes).trim();
    if (corps.isEmpty || corps == 'null') return null;
    return jsonDecode(corps) as Map<String, dynamic>;
  }

  static Future<void> statutMission(int id, String statut) async {
    await http
        .post(Uri.parse('${r.api}/missions/$id/statut'),
            headers: {'Content-Type': 'application/json'}, body: jsonEncode({'statut': statut}))
        .timeout(_delai);
  }

  /// Envoie une photo + position + détections des YOLO. L'API lance le Transformer de gravité sur les herbes
  /// « infecte », compare avec la dernière photo de la zone, crée les alertes et prévient les agents.
  static Future<Map<String, dynamic>> analyser({
    required Uint8List image,
    required double lat,
    required double lon,
    required List<Map<String, dynamic>> detections,
    int? zoneId,
    String? zoneNom,
  }) async {
    final req = http.MultipartRequest('POST', Uri.parse('${r.api}/analyse'))
      ..fields['lat'] = lat.toStringAsFixed(6)
      ..fields['lon'] = lon.toStringAsFixed(6)
      ..fields['detections'] = jsonEncode(detections)
      ..files.add(http.MultipartFile.fromBytes('image', image, filename: 'photo.jpg'));
    if (zoneId != null) req.fields['zone_id'] = '$zoneId';
    if (zoneNom != null) req.fields['zone_nom'] = zoneNom;
    final rep = await http.Response.fromStream(await req.send().timeout(const Duration(seconds: 60)));
    final corps = utf8.decode(rep.bodyBytes);
    if (rep.statusCode != 200) throw Exception('Analyse refusée (${rep.statusCode}) : $corps');
    return jsonDecode(corps) as Map<String, dynamic>;
  }

  /// Position du drone et mesures embarquées vers le jumeau 3D (contrat /api/telemetry d'Amal).
  static Future<void> telemetrie({
    required double lat,
    required double lon,
    double altM = -2,
    double cap = 0,
    String phase = 'Téléphone-drone',
    Map<String, double>? perf,
  }) async {
    final corps = {
      'drone': {'lat': lat, 'lon': lon, 'alt_m': altM, 'cap_deg': cap, 'vitesse_ms': 0.0, 'phase': phase, 'spraying': false},
      'perf': perf ??
          {'latence_ms': 0.0, 'fps': 0.0, 'ram_mo': 0.0, 'puissance_w': 0.0, 'energie_j_par_image': 0.0, 'taille_modele_mo': 0.0},
    };
    await http
        .post(Uri.parse('${r.jumeau}/api/telemetry'),
            headers: {'Content-Type': 'application/json'}, body: jsonEncode(corps))
        .timeout(const Duration(seconds: 5));
  }
}
