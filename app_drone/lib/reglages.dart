import 'package:shared_preferences/shared_preferences.dart';

/// Réglages de l'application, gardés sur le téléphone.
class Reglages {
  /// Adresse IP du PC qui fait tourner l'API (8100) et le serveur du jumeau (8000), sur le même Wi-Fi.
  String pc = '192.168.1.10';
  int portApi = 8100;
  int portJumeau = 8000;

  /// Démo à terre : la position envoyée est celle du point de mission (golfe de Gabès), pas le vrai GPS.
  bool positionDeMission = true;

  /// Modèle utilisé pour la caméra et les missions.
  String modele = Modeles.parDefaut;
  bool gpu = true;
  double seuil = 0.35;

  String get api => 'http://$pc:$portApi';
  String get jumeau => 'http://$pc:$portJumeau';

  static final Reglages instance = Reglages();

  Future<void> charger() async {
    final p = await SharedPreferences.getInstance();
    pc = p.getString('pc') ?? pc;
    portApi = p.getInt('portApi') ?? portApi;
    portJumeau = p.getInt('portJumeau') ?? portJumeau;
    positionDeMission = p.getBool('positionDeMission') ?? positionDeMission;
    modele = p.getString('modele') ?? modele;
    if (!Modeles.chemins.containsKey(modele)) modele = Modeles.parDefaut;
    gpu = p.getBool('gpu') ?? gpu;
    seuil = p.getDouble('seuil') ?? seuil;
  }

  Future<void> enregistrer() async {
    final p = await SharedPreferences.getInstance();
    await p.setString('pc', pc);
    await p.setInt('portApi', portApi);
    await p.setInt('portJumeau', portJumeau);
    await p.setBool('positionDeMission', positionDeMission);
    await p.setString('modele', modele);
    await p.setBool('gpu', gpu);
    await p.setDouble('seuil', seuil);
  }
}

/// Les trois exports LiteRT du YOLO11s (posidonie / cymodocée), entrée 640 × 640.
class Modeles {
  static const parDefaut = 'w8a32';
  static const chemins = {
    'w8a32': 'assets/models/seagrass_w8a32.tflite',
    'int8': 'assets/models/seagrass_int8.tflite',
    'fp32': 'assets/models/seagrass_fp32.tflite',
  };
  static const descriptions = {
    'w8a32': 'Poids INT8, activations FP32 · 9,9 Mo · compatible GPU',
    'int8': 'INT8 complet · 10,2 Mo · CPU / NNAPI',
    'fp32': 'FP32 · 38 Mo · référence',
  };
  /// mAP50-95 mesuré sur les 413 images de test de mergeddata (PC).
  static const map5095 = {'w8a32': 0.4565, 'int8': 0.4526, 'fp32': 0.4589};
}
