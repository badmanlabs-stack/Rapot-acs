// ====================================================
// KODE.GS - RAPOT DIGITAL ACS 2026 - v12
// ====================================================
// PERUBAHAN UTAMA v12 (dibanding snapshot 23 Agu 2026):
// - Semua kredensial hardcode DIHAPUS. Token WA dan kredensial
//   admin hanya dibaca dari Script Properties.
// - Login memakai token sesi server-side (CacheService, 6 jam)
//   dan hash SHA-256 untuk semua password.
// - Semua fungsi backend (kecuali doGet, prosesLogin,
//   hitungHashSha256, dan helper internal) menerima token
//   sebagai argumen pertama dan memvalidasi peran.
// - Modul Presensi, SPP, Registrasi Atlet Baru, dan
//   Kalkulator Pacing dibangun kembali (kontrak v11).
//
// CARA MENYIAPKAN KREDENSIAL (dilakukan pemilik, sekali saja,
// di editor Apps Script > Project Settings > Script Properties):
//   1. Jalankan fungsi hitungHashSha256("password-admin-yang-dipilih")
//      dari editor, lalu salin hasil hex yang tampil di log.
//   2. Isi Script Properties:
//        ADMIN_USERNAME       = username pelatih/admin
//        ADMIN_PASSWORD_HASH  = hex SHA-256 dari langkah 1
//        FONNTE_TOKEN         = token WA (bila memakai Fonnte)
//   3. Akun wali dibuat lewat simpanRegistrasiAtletBaru (pelatih),
//      lewat daftarAtletBaruWali (wali daftar sendiri, STATUS MENUNGGU),
//      atau ditambah manual di sheet USER_ACCOUNT dengan kolom
//      PASSWORD_HASH berisi hex SHA-256 (bukan password asli).
//   4. Jangan pernah menulis token/password asli di dalam kode,
//      komentar, maupun contoh di file ini.
// ====================================================

function doGet() {
  return HtmlService.createTemplateFromFile('index')
    .evaluate()
    .setTitle('Rapot Digital ACS 2026')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no');
}

// ====================================================
// HELPER & UTILITIES
// ====================================================

function getColumnIndex(headers, possibleNames) {
  if (!headers || !headers.length) return -1;
  for (var i = 0; i < headers.length; i++) {
    var h = String(headers[i] || "").toUpperCase().trim();
    for (var j = 0; j < possibleNames.length; j++) {
      if (h === possibleNames[j].toUpperCase().trim()) return i;
    }
  }
  return -1;
}

// Normalisasi nama untuk pencocokan PERSIS: huruf besar semua,
// spasi beruntun jadi satu spasi, tanpa spasi di ujung.
// Bandingkan selalu dengan === pada hasil fungsi ini.
function normalisasiNama(s) {
  return String(s || "").toUpperCase().replace(/\s+/g, " ").trim();
}

function standarkanNomorLomba(str) {
  if (!str) return "";
  var clean = String(str).toUpperCase().replace(/\s+/g, ' ').trim();
  var jarakMatch = clean.match(/(1500|800|400|200|100|50|25)/);
  if (!jarakMatch) return clean;
  var jarak = jarakMatch[1] + "m";

  var qualifier = "";
  if (/\bPAPAN\b/.test(clean)) qualifier = "Papan";
  else if (/\bFINS?\b/.test(clean)) qualifier = "Fin";

  var gaya = "FR";
  if (clean.indexOf("BR") !== -1 || clean.indexOf("DADA") !== -1) gaya = "BR";
  else if (clean.indexOf("BK") !== -1 || clean.indexOf("PUNGGUNG") !== -1) gaya = "BK";
  else if (clean.indexOf("BU") !== -1 || clean.indexOf("KUPU") !== -1) gaya = "BU";
  else if (clean.indexOf("IM") !== -1 || clean.indexOf("GANTI") !== -1) gaya = "IM";

  return qualifier ? (jarak + " " + qualifier + " " + gaya) : (jarak + " " + gaya);
}

// Normalisasi format waktu ke baku "m:ss.cc".
// "2.02.84" (dua titik, tanpa titik dua) -> "2:02.84"; "1..01.44" (titik ganda) -> "1:01.44".
// Dipakai saat simpan agar sheet tidak lagi berisi format titik ganda yang dulu
// salah dibaca parseKeDetik sebagai 2,02 detik (bug v13.3: 60 PB mustahil + 205 baris hilang).
function normalisasiFormatWaktu(teksWaktu) {
  if (!teksWaktu) return "";
  var s = String(teksWaktu).trim().replace(',', '.').replace(/\.+/g, '.');
  var m = s.match(/^(\d+)\.(\d{1,2})\.(\d{1,2})$/);
  if (m) return m[1] + ":" + m[2] + "." + m[3];
  return s;
}

function parseKeDetik(teksWaktu) {
  if (!teksWaktu) return 0;
  var str = String(teksWaktu).trim();
  if (str.indexOf("GMT") !== -1 || str.indexOf("1941") !== -1 || /[a-zA-Z]{3,}/.test(str)) return 0;

  var bersih = str.replace(',', '.').replace(/[^0-9\.:]/g, '').replace(/\.+/g, '.').trim();
  if (!bersih) return 0;

  if (bersih.indexOf(':') !== -1) {
    var p = bersih.split(':');
    var menit = parseFloat(p[0]) || 0;
    var detik = parseFloat(p[1]) || 0;
    // v13.6.7 — detik >= 60 tidak valid ("37:70", "3:74.87"): kembalikan 0
    // supaya baris salah ketik tidak merusak PB/HoF/grafik dan ditolak
    // validasiWaktu (dulu terbaca 37 mnt 70 dtk = 2290 dtk, grafik
    // 50m FR AZKA melonjak ke 38:10). Berlaku juga untuk jalur Sesi
    // Cepat + Import Masal yang tidak melewati mask input klien.
    if (detik >= 60) return 0;
    return (menit * 60) + detik;
  }

  // Format "m.ss.cc" (dua titik, tanpa titik dua): 2.02.84 = 2 menit 2,84 detik.
  // Tanpa cabang ini parseFloat("2.02.84") berhenti di titik kedua -> 2,02 detik (bug v13.3).
  var mTrip = bersih.match(/^(\d+)\.(\d{1,2})\.(\d{1,2})$/);
  if (mTrip) {
    // v13.6.7 — detik >= 60 tidak valid, lihat atas.
    if ((parseFloat(mTrip[2]) || 0) >= 60) return 0;
    return (parseFloat(mTrip[1]) || 0) * 60 + (parseFloat(mTrip[2] + "." + mTrip[3]) || 0);
  }

  var d = parseFloat(bersih) || 0;
  return (d < 2 || d > 7200) ? 0 : d;
}

function formatTanggalStr(val) {
  if (!val) return "";
  if (val instanceof Date) {
    if (isNaN(val.getTime())) return String(val);
    var tz = SpreadsheetApp.getActiveSpreadsheet().getSpreadsheetTimeZone();
    return Utilities.formatDate(val, tz, "dd/MM/yyyy");
  }
  var str = String(val).trim();
  if (!str) return "";
  // Tanggal dd/mm/yyyy HARUS di-parse sebagai hari/bulan/tahun.
  // new Date("01/07/2026") di Apps Script dibaca mm/dd/yyyy (7 Jan),
  // lalu diformat ulang dd/mm/yyyy — tanggal dengan hari <= 12 jadi
  // tertukar hari/bulan (bug v13.5, ketahuan dari label grafik AXEL).
  var dmy = str.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/);
  if (dmy) {
    var dd = new Date(+dmy[3], +dmy[2] - 1, +dmy[1]);
    if (!isNaN(dd.getTime())) {
      var tz0 = SpreadsheetApp.getActiveSpreadsheet().getSpreadsheetTimeZone();
      return Utilities.formatDate(dd, tz0, "dd/MM/yyyy");
    }
  }
  // Coba parse sebagai tanggal; bila valid, format dd/MM/yyyy.
  // Bila tidak valid, kembalikan string asli (jangan pernah
  // mengembalikan tanggal hardcode).
  var d = new Date(str);
  if (!isNaN(d.getTime())) {
    var tz2 = SpreadsheetApp.getActiveSpreadsheet().getSpreadsheetTimeZone();
    return Utilities.formatDate(d, tz2, "dd/MM/yyyy");
  }
  if (str.indexOf("T") !== -1) str = str.split("T")[0];
  if (str.indexOf("-") !== -1) {
    var p = str.split("-");
    if (p.length === 3 && p[0].length === 4) return p[2] + "/" + p[1] + "/" + p[0];
  }
  return str;
}

// Format detik ke "m:ss.cc", contoh 36.26 -> "0:36.26".
function formatWaktuDetik(detik) {
  var d = Number(detik) || 0;
  var menit = Math.floor(d / 60);
  var sisa = d - menit * 60;
  var sisaStr = sisa.toFixed(2);
  if (Number(sisaStr) < 10) sisaStr = "0" + sisaStr;
  return menit + ":" + sisaStr;
}

// Batas bawah wajar (detik) per jarak, dan batas atas umum.
var BATAS_WAKTU_MIN = { "25": 8, "50": 15, "100": 30, "200": 70, "400": 160, "800": 360, "1500": 700 };
var BATAS_WAKTU_MAX = 7200;

// Mengembalikan string error bila waktu di luar batas, atau null bila wajar.
// Pesan selalu menyebut nomor lomba dan batasnya.
function validasiWaktu(nomorLomba, detik) {
  var nomor = standarkanNomorLomba(nomorLomba);
  var m = nomor.match(/(25|50|100|200|400|800|1500)/);
  var batasMin = m ? BATAS_WAKTU_MIN[m[1]] : 0;
  if (!(detik > 0)) return "Waktu tidak valid untuk nomor " + nomor + ".";
  if (detik > BATAS_WAKTU_MAX) return "Waktu " + detik + " detik untuk nomor " + nomor + " melebihi batas atas " + BATAS_WAKTU_MAX + " detik.";
  if (batasMin && detik < batasMin) return "Waktu " + detik + " detik untuk nomor " + nomor + " di bawah batas bawah wajar " + batasMin + " detik.";
  return null;
}

function namaBulanIndonesia(bulanIndex) {
  var nama = ["Januari", "Februari", "Maret", "April", "Mei", "Juni", "Juli", "Agustus", "September", "Oktober", "November", "Desember"];
  return nama[bulanIndex] || "";
}

// Ubah berbagai bentuk "bulan tahun" menjadi {bulanIndex, tahun, nama}.
// Menerima: "November 2026", "Nov 2026", "11/2026", "2026-11", "11-2026".
// Mengembalikan null bila tidak bisa diparse.
function parseBulanTahun(str) {
  if (!str) return null;
  var s = String(str).trim();
  var namaPanjang = ["januari", "februari", "maret", "april", "mei", "juni", "juli", "agustus", "september", "oktober", "november", "desember"];
  var namaSingkat = ["jan", "feb", "mar", "apr", "mei", "jun", "jul", "agu", "sep", "okt", "nov", "des"];
  var lower = s.toLowerCase();
  var tahunMatch = s.match(/(19|20)\d{2}/);
  var tahun = tahunMatch ? parseInt(tahunMatch[0], 10) : null;
  var bulanIndex = -1;
  for (var i = 0; i < 12; i++) {
    if (lower.indexOf(namaPanjang[i]) !== -1 || lower.indexOf(namaSingkat[i]) !== -1) { bulanIndex = i; break; }
  }
  if (bulanIndex === -1) {
    var angka = s.match(/(\d{1,2})[\/\-](\d{4})|(\d{4})[\/\-](\d{1,2})/);
    if (angka) {
      if (angka[1] && angka[2]) { bulanIndex = parseInt(angka[1], 10) - 1; tahun = parseInt(angka[2], 10); }
      else if (angka[3] && angka[4]) { bulanIndex = parseInt(angka[4], 10) - 1; tahun = parseInt(angka[3], 10); }
    } else {
      var hanyaAngka = s.match(/^(\d{1,2})$/);
      if (hanyaAngka) bulanIndex = parseInt(hanyaAngka[1], 10) - 1;
    }
  }
  if (bulanIndex < 0 || bulanIndex > 11) return null;
  return { bulanIndex: bulanIndex, tahun: tahun, nama: namaBulanIndonesia(bulanIndex) };
}

// Format "bulan tahun" apa pun menjadi "Nama Bulan Indonesia YYYY"
// (atau hanya nama bulan bila tahun tidak diketahui).
function formatBulanTahunIndonesia(str) {
  var p = parseBulanTahun(str);
  if (!p) return String(str || "");
  return p.tahun ? (p.nama + " " + p.tahun) : p.nama;
}

// "yyyy-MM-dd" -> "dd/MM/yyyy". Bila sudah dd/MM/yyyy, dikembalikan apa adanya.
function tanggalYmdKeDmy(ymd) {
  var s = String(ymd || "").trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) {
    var p = s.substring(0, 10).split("-");
    return p[2] + "/" + p[1] + "/" + p[0];
  }
  return formatTanggalStr(s);
}

// Apakah dua nilai tanggal merujuk hari yang sama (dibandingkan dd/MM/yyyy)?
function tanggalSama(a, b) {
  return formatTanggalStr(a) === formatTanggalStr(b);
}

// Jalankan fn di dalam ScriptLock. Bila lock gagal, kembalikan error sibuk.
function denganLock(fn) {
  var lock = LockService.getScriptLock();
  var ok = false;
  try {
    ok = lock.tryLock(10000);
  } catch (e) {
    ok = false;
  }
  if (!ok) return { error: "Sistem sibuk, coba lagi sebentar." };
  try {
    return fn();
  } finally {
    try { lock.releaseLock(); } catch (e2) {}
  }
}

function hapusCacheDaftarAtlet(atletKey) {
  try {
    var cache = CacheService.getScriptCache();
    cache.remove("DAFTAR_ATLET_pelatih_");
    if (atletKey) cache.remove("DAFTAR_ATLET_wali_" + normalisasiNama(atletKey));
  } catch (e) {}
}

// ====================================================
// KEAMANAN - HASH, SESI, DAN PERAN
// ====================================================

// Mengembalikan hex SHA-256 dari teks.
// CARA PAKAI (pemilik, sekali saja, di editor Apps Script):
// jalankan fungsi ini dengan password yang dipilih, salin hasil
// hex dari log, lalu tempelkan sebagai nilai Script Properties
// ADMIN_PASSWORD_HASH (untuk pelatih) atau kolom PASSWORD_HASH
// di sheet USER_ACCOUNT (untuk wali). Jangan simpan password
// asli di mana pun di kode atau di Sheet.
function hitungHashSha256(teks) {
  var bytes = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, String(teks || ""), Utilities.Charset.UTF_8);
  var hex = "";
  for (var i = 0; i < bytes.length; i++) {
    var v = (bytes[i] < 0 ? bytes[i] + 256 : bytes[i]).toString(16);
    if (v.length === 1) v = "0" + v;
    hex += v;
  }
  return hex;
}

function adalahHashSha256(s) {
  return /^[0-9a-f]{64}$/i.test(String(s || "").trim());
}

// Buat password acak 8 karakter (huruf + angka). Hanya dipakai
// saat registrasi atlet baru; password aslinya tidak disimpan.
function buatPasswordAcak() {
  var chars = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789";
  var hasil = "";
  var uuid = Utilities.getUuid().replace(/-/g, "");
  for (var i = 0; i < 8; i++) {
    var idx = Math.floor(Math.random() * chars.length);
    // Campur sumber acak agar tidak bergantung pada satu sumber saja.
    if (i < uuid.length) idx = (idx + parseInt(uuid.charAt(i), 16)) % chars.length;
    hasil += chars.charAt(idx);
  }
  return hasil;
}

function buatTokenSesi() {
  return (Utilities.getUuid() + Utilities.getUuid()).replace(/-/g, "");
}

// Internal: baca sesi dari cache. Mengembalikan objek sesi atau null.
function validasiToken(token) {
  if (!token) return null;
  try {
    var raw = CacheService.getScriptCache().get("SESS_" + String(token));
    if (!raw) return null;
    var sesi = JSON.parse(raw);
    if (!sesi || !sesi.role) return null;
    return sesi;
  } catch (e) {
    return null;
  }
}

// Internal: validasi token + peran. Mengembalikan objek sesi bila
// lolos; melempar Error("SESI_HABIS") atau Error("AKSES_DITOLAK")
// bila tidak. Pemanggil publik menangkap error ini dan mengubahnya
// menjadi {error: "..."}.
function butuhPeran(token, peranYangDiizinkan) {
  var sesi = validasiToken(token);
  if (!sesi) throw new Error("SESI_HABIS");
  var daftar = Array.isArray(peranYangDiizinkan) ? peranYangDiizinkan : [peranYangDiizinkan];
  if (daftar.indexOf(sesi.role) === -1) throw new Error("AKSES_DITOLAK");
  return sesi;
}

// Internal: apakah sesi wali ini boleh mengakses data atlet bernama
// `nama` (dibandingkan persis setelah normalisasi, terhadap
// panggilan maupun nama lengkap yang dikenal)? Pelatih selalu boleh.
function bolehAksesAtlet(sesi, nama, namaLengkap) {
  if (!sesi) return false;
  if (sesi.role === "pelatih") return true;
  var kunci = normalisasiNama(sesi.atletKey);
  if (!kunci) return false;
  if (normalisasiNama(nama) === kunci) return true;
  if (namaLengkap && normalisasiNama(namaLengkap) === kunci) return true;
  return false;
}

// Internal: ambil (atau buat bila belum ada) sheet USER_ACCOUNT
// dengan header USERNAME, PASSWORD_HASH, ROLE, ATLET_KEY,
// HARUS_GANTI_PASSWORD.
function getUserAccountSheet() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheet = ss.getSheetByName("USER_ACCOUNT");
  if (!sheet) {
    sheet = ss.insertSheet("USER_ACCOUNT");
    sheet.appendRow(["USERNAME", "PASSWORD_HASH", "ROLE", "ATLET_KEY", "HARUS_GANTI_PASSWORD"]);
  }
  return sheet;
}

// ====================================================
// MODUL CORE FONNTE WA GATEWAY
// ====================================================

// Hanya membaca Script Properties. Bila kosong, kembalikan "".
function getFonnteToken() {
  var propToken = PropertiesService.getScriptProperties().getProperty("FONNTE_TOKEN");
  return propToken ? propToken : "";
}

function kirimPesanFonnte(targetPhone, messageText) {
  var token = getFonnteToken();
  if (!token) return "Token Fonnte belum diatur di Script Properties";
  try {
    var hpClean = String(targetPhone).replace(/[^0-9]/g, '');
    if (hpClean.indexOf("08") === 0) hpClean = "628" + hpClean.substring(2);

    if (!hpClean || hpClean.length < 8) {
      return "Nomor HP tujuan tidak valid.";
    }

    var options = {
      'method': 'post',
      'headers': { 'Authorization': token },
      'payload': {
        'target': hpClean,
        'message': messageText
      },
      'muteHttpExceptions': true
    };
    var response = UrlFetchApp.fetch('https://api.fonnte.com/send', options);
    var resObj = JSON.parse(response.getContentText());
    return resObj.status ? "WA Terkirim!" : ("Gagal Kirim WA: " + (resObj.reason || resObj.detail || "Error Fonnte"));
  } catch (err) {
    return "Error Fonnte: " + err.toString();
  }
}

function kirimNotifikasiWaTagihanFonnte(token, payload) {
  try {
    butuhPeran(token, ["pelatih"]);
  } catch (e) {
    return { error: e.message };
  }
  try {
    var targetHp = payload.noHp || payload.noHpWali;
    if (!targetHp) return { error: "Nomor WhatsApp tujuan tidak ditemukan / belum diisi." };

    var namaAtlet = payload.namaLengkap || payload.namaAtlet || "Atlet";
    var namaEvent = payload.namaEvent || "Kejuaraan Renang";
    var totalTagihan = payload.totalTagihan || ("Rp " + (parseInt(payload.totalBiaya) || 0).toLocaleString('id-ID'));
    var statusBayar = payload.statusBayar || "Belum Lunas";
    var nomorDiikuti = payload.nomorDiikuti || "-";

    var pesanWA = "📋 *REKAP PENDAFTARAN LOMBA ACS BANJARNEGARA*\n" +
                  "===================================\n\n" +
                  "Yth. Wali/Orang Tua dari *" + namaAtlet.toUpperCase() + "*,\n\n" +
                  "Berikut rincian pendaftaran & tagihan kejuaraan:\n" +
                  "🏆 *Event:* " + namaEvent + "\n" +
                  "🏊‍♂️ *Nomor Lomba:* " + nomorDiikuti + "\n" +
                  "💰 *Total Tagihan:* " + totalTagihan + "\n" +
                  "📌 *Status Pembayaran:* *" + statusBayar.toUpperCase() + "*\n\n";

    if (String(statusBayar).toLowerCase() !== "lunas") {
      pesanWA += "Mohon konfirmasi jika pembayaran telah dilakukan. Terima kasih! 💦\n\n";
    } else {
      pesanWA += "Terima kasih, pembayaran telah kami terima LUNAS. 💦\n\n";
    }

    pesanWA += "_Pesan ini otomatis dikirim oleh Cybermin ACS HUB Banjarnegara_";

    var statusKirim = kirimPesanFonnte(targetHp, pesanWA);

    if (statusKirim.indexOf("WA Terkirim") !== -1) {
      return { success: "Pesan WhatsApp tagihan berhasil terkirim via Fonnte ke " + targetHp };
    } else {
      return { error: statusKirim };
    }
  } catch (err) {
    return { error: "Exception WA Server: " + err.toString() };
  }
}

// ====================================================
// AUTHENTIKASI & USER MANAGEMENT
// ====================================================

function prosesLogin(username, password) {
  try {
    var uRaw = String(username || "").trim();
    var pRaw = String(password || "");
    if (!uRaw || !pRaw) return { error: "Username atau Password salah!" };

    var props = PropertiesService.getScriptProperties();
    var adminUser = props.getProperty("ADMIN_USERNAME") || "";
    var adminHash = props.getProperty("ADMIN_PASSWORD_HASH") || "";

    // Login pelatih/admin: username dibandingkan case-sensitive
    // apa adanya; password dicocokkan sebagai hash SHA-256,
    // case-sensitive (tanpa perubahan huruf).
    if (adminUser && uRaw === adminUser && adminHash) {
      if (hitungHashSha256(pRaw) === String(adminHash).trim().toLowerCase()) {
        var tokenAdmin = buatTokenSesi();
        var sesiAdmin = { role: "pelatih", username: adminUser, atletKey: "" };
        CacheService.getScriptCache().put("SESS_" + tokenAdmin, JSON.stringify(sesiAdmin), 21600);
        return { role: "pelatih", username: adminUser, atletKey: "", token: tokenAdmin, mustChangePassword: false };
      }
      return { error: "Username atau Password salah!" };
    }

    // Login wali: HANYA lewat sheet USER_ACCOUNT. Tidak ada lagi
    // login memakai nama panggilan / nama lengkap / password umum.
    var sheet = getUserAccountSheet();
    var data = sheet.getDataRange().getDisplayValues();
    if (data.length < 2) return { error: "Username atau Password salah!" };
    var headers = data[0];
    var idxUser = getColumnIndex(headers, ["USERNAME"]);
    var idxHash = getColumnIndex(headers, ["PASSWORD_HASH"]);
    var idxRole = getColumnIndex(headers, ["ROLE"]);
    var idxAtlet = getColumnIndex(headers, ["ATLET_KEY"]);
    var idxGanti = getColumnIndex(headers, ["HARUS_GANTI_PASSWORD"]);
    if (idxUser === -1) idxUser = 0;
    if (idxHash === -1) idxHash = 1;
    if (idxRole === -1) idxRole = 2;
    if (idxAtlet === -1) idxAtlet = 3;
    if (idxGanti === -1) idxGanti = 4;

    var uCari = uRaw.toUpperCase();
    for (var i = 1; i < data.length; i++) {
      var userTersimpan = String(data[i][idxUser] || "").trim();
      if (!userTersimpan || userTersimpan.toUpperCase() !== uCari) continue;
      var tersimpan = String(data[i][idxHash] || "");
      var cocok = false;
      if (adalahHashSha256(tersimpan)) {
        cocok = (hitungHashSha256(pRaw) === tersimpan.trim().toLowerCase());
      } else {
        // Migrasi peninggalan lama: nilai tersimpan bukan hash.
        // Bandingkan sebagai teks biasa; bila cocok, simpan ulang
        // sebagai hash agar ke depannya hanya hash yang tersimpan.
        if (tersimpan !== "" && pRaw === tersimpan) {
          cocok = true;
          try {
            sheet.getRange(i + 1, idxHash + 1).setValue(hitungHashSha256(pRaw));
          } catch (eMig) {}
        }
      }
      if (!cocok) return { error: "Username atau Password salah!" };
      var roleWali = String(data[i][idxRole] || "wali").trim().toLowerCase() || "wali";
      var atletKey = String(data[i][idxAtlet] || userTersimpan).trim();
      var harusGanti = String(data[i][idxGanti] || "").trim().toUpperCase() === "YA";
      // Pendaftar baru yang belum disetujui pelatih tidak boleh login.
      if (bacaStatusAtlet_(atletKey) === "MENUNGGU") {
        return { error: "Pendaftaran " + atletKey + " masih menunggu persetujuan pelatih." };
      }
      var tokenWali = buatTokenSesi();
      var sesiWali = { role: roleWali, username: userTersimpan, atletKey: atletKey };
      CacheService.getScriptCache().put("SESS_" + tokenWali, JSON.stringify(sesiWali), 21600);
      return { role: roleWali, username: userTersimpan, atletKey: atletKey, token: tokenWali, mustChangePassword: harusGanti };
    }

    return { error: "Username atau Password salah!" };
  } catch (err) {
    return { error: err.toString() };
  }
}

function ubahPassword(token, passwordLama, passwordBaru) {
  var sesi;
  try {
    sesi = butuhPeran(token, ["pelatih", "wali"]);
  } catch (e) {
    return { error: e.message };
  }
  if (!passwordBaru || String(passwordBaru).length < 6) {
    return { error: "Password baru minimal 6 karakter." };
  }
  if (!passwordLama) return { error: "Password lama wajib diisi." };
  return denganLock(function() {
    try {
      if (sesi.role === "pelatih") {
        var props = PropertiesService.getScriptProperties();
        var hashLama = props.getProperty("ADMIN_PASSWORD_HASH") || "";
        if (!hashLama || hitungHashSha256(String(passwordLama)) !== String(hashLama).trim().toLowerCase()) {
          return { error: "Password lama salah." };
        }
        props.setProperty("ADMIN_PASSWORD_HASH", hitungHashSha256(String(passwordBaru)));
        return { success: "Password berhasil diubah." };
      }
      // Wali: verifikasi terhadap baris USER_ACCOUNT-nya sendiri.
      var sheet = getUserAccountSheet();
      var data = sheet.getDataRange().getDisplayValues();
      var headers = data[0] || [];
      var idxUser = getColumnIndex(headers, ["USERNAME"]);
      var idxHash = getColumnIndex(headers, ["PASSWORD_HASH"]);
      var idxGanti = getColumnIndex(headers, ["HARUS_GANTI_PASSWORD"]);
      if (idxUser === -1) idxUser = 0;
      if (idxHash === -1) idxHash = 1;
      if (idxGanti === -1) idxGanti = 4;
      for (var i = 1; i < data.length; i++) {
        if (String(data[i][idxUser] || "").trim().toUpperCase() === String(sesi.username || "").trim().toUpperCase()) {
          var tersimpan = String(data[i][idxHash] || "");
          var cocok = false;
          if (adalahHashSha256(tersimpan)) {
            cocok = (hitungHashSha256(String(passwordLama)) === tersimpan.trim().toLowerCase());
          } else {
            cocok = (String(passwordLama) === tersimpan);
          }
          if (!cocok) return { error: "Password lama salah." };
          sheet.getRange(i + 1, idxHash + 1).setValue(hitungHashSha256(String(passwordBaru)));
          sheet.getRange(i + 1, idxGanti + 1).setValue("TIDAK");
          return { success: "Password berhasil diubah." };
        }
      }
      return { error: "Akun wali tidak ditemukan." };
    } catch (err) {
      return { error: err.toString() };
    }
  });
}

// Reset password wali (lupa password) — HANYA pelatih.
// Password lama langsung tidak berlaku. Password baru dibuat acak
// (8 karakter, seperti saat registrasi), hanya hash-nya yang
// disimpan; password aslinya HANYA tampil sekali di hasil fungsi
// ini dan tidak disimpan di mana pun. Wali wajib menggantinya
// saat login pertama (HARUS_GANTI_PASSWORD = "YA").
// Bila atlet belum punya baris di USER_ACCOUNT (atlet lama),
// baris dibuatkan dulu setelah dipastikan atletnya ada di
// PROFIL_ATLET.
function resetPasswordWali(token, usernameAtlet) {
  var sesi;
  try {
    sesi = butuhPeran(token, ["pelatih"]);
  } catch (e) {
    return { error: e.message };
  }
  var kunci = normalisasiNama(usernameAtlet);
  if (!kunci) return { error: "Nama panggilan atlet wajib diisi." };
  return denganLock(function() {
    try {
      var passwordBaru = buatPasswordAcak();
      var hashBaru = hitungHashSha256(passwordBaru);
      var sheetAkun = getUserAccountSheet();
      var data = sheetAkun.getDataRange().getDisplayValues();
      var headers = data[0] || [];
      var idxUser = getColumnIndex(headers, ["USERNAME"]);
      var idxHash = getColumnIndex(headers, ["PASSWORD_HASH"]);
      var idxRole = getColumnIndex(headers, ["ROLE"]);
      var idxAtlet = getColumnIndex(headers, ["ATLET_KEY"]);
      var idxGanti = getColumnIndex(headers, ["HARUS_GANTI_PASSWORD"]);
      if (idxUser === -1) idxUser = 0;
      if (idxHash === -1) idxHash = 1;
      if (idxRole === -1) idxRole = 2;
      if (idxAtlet === -1) idxAtlet = 3;
      if (idxGanti === -1) idxGanti = 4;
      for (var i = 1; i < data.length; i++) {
        if (normalisasiNama(data[i][idxUser]) === kunci) {
          sheetAkun.getRange(i + 1, idxHash + 1).setValue(hashBaru);
          sheetAkun.getRange(i + 1, idxGanti + 1).setValue("YA");
          return { success: "Password wali untuk " + kunci + " berhasil direset.", username: kunci, passwordBaru: passwordBaru };
        }
      }
      // Belum punya akun: pastikan atletnya ada di PROFIL_ATLET,
      // lalu buatkan baris akun wali baru.
      var ss = SpreadsheetApp.getActiveSpreadsheet();
      var sheetProfil = ss.getSheetByName("PROFIL_ATLET") || ss.getSheetByName("PROFIL");
      if (!sheetProfil) return { error: "Atlet tidak ditemukan di data PROFIL_ATLET" };
      var dataProfil = sheetProfil.getDataRange().getDisplayValues();
      if (dataProfil.length < 2) return { error: "Atlet tidak ditemukan di data PROFIL_ATLET" };
      var idxPanggilan = getColumnIndex(dataProfil[0], ["NAMA_PANGGILAN", "PANGGILAN", "KEY"]);
      if (idxPanggilan === -1) idxPanggilan = 0;
      var ditemukan = false;
      for (var p = 1; p < dataProfil.length; p++) {
        if (normalisasiNama(dataProfil[p][idxPanggilan]) === kunci) { ditemukan = true; break; }
      }
      if (!ditemukan) return { error: "Atlet tidak ditemukan di data PROFIL_ATLET" };
      sheetAkun.appendRow([kunci, hashBaru, "wali", kunci, "YA"]);
      return { success: "Akun wali untuk " + kunci + " berhasil dibuat (atlet lama belum punya akun).", username: kunci, passwordBaru: passwordBaru };
    } catch (err) {
      return { error: err.toString() };
    }
  });
}

// ====================================================
// MODUL ATLET & PROFIL
// ====================================================

function getNamaAtletList(token, paksaSegar) {
  var sesi;
  try {
    sesi = butuhPeran(token, ["pelatih", "wali"]);
  } catch (e) {
    return { error: e.message };
  }
  try {
    var cache = CacheService.getScriptCache();
    var cacheKey = "DAFTAR_ATLET_" + sesi.role + "_" + normalisasiNama(sesi.atletKey || "");
    // Bila paksaSegar true, lewati pembacaan cache dan baca langsung
    // dari Sheet; hasilnya tetap disimpan ke cache seperti biasa.
    if (!paksaSegar) {
      try {
        var cached = cache.get(cacheKey);
        if (cached) return JSON.parse(cached);
      } catch (eCache) {}
    }
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var sheetProfil = ss.getSheetByName("PROFIL_ATLET") || ss.getSheetByName("PROFIL");
    var sheetWaktu = ss.getSheetByName("LOG_WAKTU") || ss.getSheetByName("DATABASE_ACS");

    if (!sheetProfil) return [];
    var dataProfil = sheetProfil.getDataRange().getValues();
    if (dataProfil.length < 2) return [];

    var headersP = dataProfil[0];
    var idxPanggilan = getColumnIndex(headersP, ["NAMA_PANGGILAN", "PANGGILAN", "KEY"]);
    var idxLengkap = getColumnIndex(headersP, ["NAMA_LENGKAP", "NAMA LENGKAP", "NAMA SISWA", "NAMA"]);
    var idxGender = getColumnIndex(headersP, ["GENDER", "JENIS_KELAMIN", "JK"]);
    var idxTglLahir = getColumnIndex(headersP, ["TGL_LAHIR", "TANGGAL_LAHIR", "LAHIR", "TANGGAL LAHIR"]);
    var idxFoto = getColumnIndex(headersP, ["FOTO_BASE64", "FOTO", "AVATAR"]);
    var idxNoHp = getColumnIndex(headersP, ["NOMOR HP", "NOMOR_HP", "NO_HP", "NO HP", "NO_WA", "HP_WALI"]);

    if (idxPanggilan === -1) idxPanggilan = 0;
    if (idxLengkap === -1) idxLengkap = 1;
    if (idxGender === -1) idxGender = 2;
    if (idxTglLahir === -1) idxTglLahir = 3;
    if (idxFoto === -1) idxFoto = 6;
    if (idxNoHp === -1) idxNoHp = 7;
    var idxStatus = idxStatusProfil_(headersP);

    var listAtlet = [];
    var lookupExact = {};
    var tz = ss.getSpreadsheetTimeZone();

    for (var i = 1; i < dataProfil.length; i++) {
      var row = dataProfil[i];
      var panggilan = String(row[idxPanggilan] || "").trim().toUpperCase();
      var lengkap = String(row[idxLengkap] || "").trim();
      var gender = String(row[idxGender] || "").trim();
      // Pendaftar baru yang belum disetujui pelatih tidak muncul di mana pun.
      if (isPendaftarMenunggu_(row, idxStatus)) continue;

      var rawTgl = row[idxTglLahir];
      var tglStr = (rawTgl instanceof Date) ? Utilities.formatDate(rawTgl, tz, "dd/MM/yyyy") : formatTanggalStr(rawTgl);

      // Wali hanya menerima anaknya sendiri. Pelatih menerima semua,
      // tetap tanpa foto base64 (foto hanya diambil lewat rapot
      // per atlet) tapi dengan noHp.
      var isAnakSendiri = (sesi.role === "wali") && (normalisasiNama(panggilan) === normalisasiNama(sesi.atletKey) || normalisasiNama(lengkap) === normalisasiNama(sesi.atletKey));
      if (sesi.role === "wali" && !isAnakSendiri) continue;

      var foto = isAnakSendiri ? normalisasiUrlFoto(String(row[idxFoto] || "").trim()) : "";
      var noHp = (idxNoHp !== -1) ? String(row[idxNoHp] || "").replace(/'/g, '').trim() : "";

      if (panggilan !== "") {
        var atletIdx = listAtlet.length;
        var atletObj = {
          panggilan: panggilan,
          lengkap: lengkap || panggilan,
          gender: gender,
          tglLahir: tglStr,
          foto: foto,
          noHp: noHp,
          allPbMap: {}
        };
        listAtlet.push(atletObj);

        var keyP = normalisasiNama(panggilan);
        var keyL = normalisasiNama(lengkap);
        lookupExact[keyP] = atletIdx;
        if (keyL !== "") lookupExact[keyL] = atletIdx;
      }
    }

    if (sheetWaktu) {
      var dataWaktu = sheetWaktu.getDataRange().getDisplayValues();
      if (dataWaktu.length > 1) {
        var headersW = dataWaktu[0];
        var idxWNama = getColumnIndex(headersW, ["NAMA_ATLET", "NAMA", "NAMA PANGGILAN", "ATLET"]);
        var idxWNomor = getColumnIndex(headersW, ["NOMOR_LOMBA", "NOMOR", "NOMOR LOMBA", "EVENT"]);
        var idxWWaktu = getColumnIndex(headersW, ["WAKTU", "CATATAN_WAKTU", "HASIL"]);

        if (idxWNama === -1) idxWNama = 0;
        if (idxWNomor === -1) idxWNomor = 1;
        if (idxWWaktu === -1) idxWWaktu = 3;

        for (var j = 1; j < dataWaktu.length; j++) {
          var rowW = dataWaktu[j];
          var rawNamaUpper = String(rowW[idxWNama] || "").trim().toUpperCase();
          var rawNomor = String(rowW[idxWNomor] || "").trim();
          var rawWaktu = String(rowW[idxWWaktu] || "").trim();

          if (rawNamaUpper !== "" && rawNomor !== "" && rawWaktu !== "") {
            var nomorKey = standarkanNomorLomba(rawNomor);
            var dtk = parseKeDetik(rawWaktu);
            if (dtk > 0 && lookupExact.hasOwnProperty(normalisasiNama(rawNamaUpper))) {
              var targetIdx = lookupExact[normalisasiNama(rawNamaUpper)];
              var targetPbMap = listAtlet[targetIdx].allPbMap;
              if (!targetPbMap[nomorKey] || dtk < targetPbMap[nomorKey].detik) {
                targetPbMap[nomorKey] = { waktuStr: rawWaktu, detik: dtk };
              }
            }
          }
        }
      }
    }

    try { cache.put(cacheKey, JSON.stringify(listAtlet), 300); } catch (ePut) {}
    return listAtlet;
  } catch (err) {
    return { error: err.toString() };
  }
}

// ====================================================
// DASHBOARD WALI: STATISTIK KLUB & DAFTAR TERKUNCI (v13.7.1)
// ====================================================

function hitungKUServer_(tglLahirVal) {
  if (!tglLahirVal) return "KU IV";
  var d = null;
  if (tglLahirVal instanceof Date) {
    d = tglLahirVal;
  } else {
    var str = String(tglLahirVal).trim();
    var iso = str.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
    var dmy = str.match(/^(\d{1,2})[\/\-.](\d{1,2})[\/\-.](\d{4})/);
    if (iso) d = new Date(+iso[1], +iso[2] - 1, +iso[3]);
    else if (dmy) d = new Date(+dmy[3], +dmy[2] - 1, +dmy[1]);
  }
  if (!d || isNaN(d.getTime())) return "KU IV";
  var now = new Date();
  var umur = now.getFullYear() - d.getFullYear();
  var md = now.getMonth() - d.getMonth();
  if (md < 0 || (md === 0 && now.getDate() < d.getDate())) umur--;
  if (umur < 0 || umur > 120) return "KU IV";
  if (umur >= 19) return "KU Senior";
  if (umur >= 16) return "KU I";
  if (umur >= 14) return "KU II";
  if (umur >= 12) return "KU III";
  if (umur >= 10) return "KU IV";
  return "KU V";
}

// Internal: indeks kolom STATUS di header PROFIL_ATLET (-1 bila belum ada).
// STATUS menandai persetujuan pendaftaran atlet baru: "MENUNGGU" (wali daftar
// sendiri, belum disetujui pelatih), "AKTIF", atau kosong (= aktif, data lama).
function idxStatusProfil_(headersP) {
  return getColumnIndex(headersP, ["STATUS", "STATUS_PERSETUJUAN"]);
}

// Internal: TRUE bila baris PROFIL_ATLET berstatus MENUNGGU (pendaftar baru
// yang belum disetujui pelatih). STATUS kosong = atlet aktif (data lama).
function isPendaftarMenunggu_(row, idxStatus) {
  if (idxStatus === -1 || idxStatus === undefined || idxStatus === null) return false;
  return String(row[idxStatus] || "").trim().toUpperCase() === "MENUNGGU";
}

// Internal: baca STATUS PROFIL_ATLET untuk satu atlet ("MENUNGGU" / "AKTIF"
// / ""). Dipakai prosesLogin untuk menolak login pendaftar yang belum
// disetujui pelatih.
function bacaStatusAtlet_(atletKey) {
  try {
    var kunci = normalisasiNama(atletKey);
    if (!kunci) return "";
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var sheet = ss.getSheetByName("PROFIL_ATLET") || ss.getSheetByName("PROFIL");
    if (!sheet) return "";
    var data = sheet.getDataRange().getValues();
    if (data.length < 2) return "";
    var idxP = getColumnIndex(data[0], ["NAMA_PANGGILAN", "PANGGILAN", "KEY"]);
    if (idxP === -1) idxP = 0;
    var idxS = idxStatusProfil_(data[0]);
    if (idxS === -1) return "";
    for (var i = 1; i < data.length; i++) {
      if (normalisasiNama(data[i][idxP]) === kunci) {
        return String(data[i][idxS] || "").trim().toUpperCase();
      }
    }
  } catch (e) {}
  return "";
}

// Internal: hapus cache statistik klub (dipakai setelah daftar/setujui/tolak
// pendaftar supaya angka dashboard tidak basi 300 detik).
function hapusCacheStatistikKlub_() {
  try { CacheService.getScriptCache().remove("STAT_KLUB_WALI_V1"); } catch (e) {}
}

function getStatistikKlubWali(token) {
  try {
    butuhPeran(token, ["pelatih", "wali"]);
  } catch (e) {
    return { error: e.message };
  }
  try {
    var cache = CacheService.getScriptCache();
    var cacheKey = "STAT_KLUB_WALI_V1";
    try {
      var cached = cache.get(cacheKey);
      if (cached) return JSON.parse(cached);
    } catch (eCache) {}

    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var sheetProfil = ss.getSheetByName("PROFIL_ATLET") || ss.getSheetByName("PROFIL");
    var sheetWaktu = ss.getSheetByName("LOG_WAKTU") || ss.getSheetByName("DATABASE_ACS");

    if (!sheetProfil) return { totalAtlet: 0, atletBerPb: 0, totalPb: 0 };
    var dataProfil = sheetProfil.getDataRange().getValues();
    if (dataProfil.length < 2) return { totalAtlet: 0, atletBerPb: 0, totalPb: 0 };

    var headersP = dataProfil[0];
    var idxPanggilan = getColumnIndex(headersP, ["NAMA_PANGGILAN", "PANGGILAN", "KEY"]);
    var idxLengkap = getColumnIndex(headersP, ["NAMA_LENGKAP", "NAMA LENGKAP", "NAMA SISWA", "NAMA"]);
    if (idxPanggilan === -1) idxPanggilan = 0;
    if (idxLengkap === -1) idxLengkap = 1;
    var idxStatus = idxStatusProfil_(headersP);

    var totalAtlet = 0;
    var lookupExact = {};
    var pbMapPerAtlet = [];

    for (var i = 1; i < dataProfil.length; i++) {
      var row = dataProfil[i];
      var panggilan = String(row[idxPanggilan] || "").trim().toUpperCase();
      if (!panggilan) continue;
      if (isPendaftarMenunggu_(row, idxStatus)) continue;
      var lengkap = String(row[idxLengkap] || "").trim();
      var idx = pbMapPerAtlet.length;
      pbMapPerAtlet.push({});
      totalAtlet++;
      var keyP = normalisasiNama(panggilan);
      var keyL = normalisasiNama(lengkap);
      lookupExact[keyP] = idx;
      if (keyL !== "") lookupExact[keyL] = idx;
    }

    if (sheetWaktu) {
      var dataWaktu = sheetWaktu.getDataRange().getDisplayValues();
      if (dataWaktu.length > 1) {
        var headersW = dataWaktu[0];
        var idxWNama = getColumnIndex(headersW, ["NAMA_ATLET", "NAMA", "NAMA PANGGILAN", "ATLET"]);
        var idxWNomor = getColumnIndex(headersW, ["NOMOR_LOMBA", "NOMOR", "NOMOR LOMBA", "EVENT"]);
        var idxWWaktu = getColumnIndex(headersW, ["WAKTU", "CATATAN_WAKTU", "HASIL"]);
        if (idxWNama === -1) idxWNama = 0;
        if (idxWNomor === -1) idxWNomor = 1;
        if (idxWWaktu === -1) idxWWaktu = 3;

        for (var j = 1; j < dataWaktu.length; j++) {
          var rowW = dataWaktu[j];
          var rawNama = normalisasiNama(rowW[idxWNama]);
          var rawNomor = String(rowW[idxWNomor] || "").trim();
          var rawWaktu = String(rowW[idxWWaktu] || "").trim();
          if (rawNama !== "" && rawNomor !== "" && rawWaktu !== "") {
            var dtk = parseKeDetik(rawWaktu);
            if (dtk > 0 && lookupExact.hasOwnProperty(rawNama)) {
              var nomorKey = standarkanNomorLomba(rawNomor);
              var targetIdx = lookupExact[rawNama];
              pbMapPerAtlet[targetIdx][nomorKey] = true;
            }
          }
        }
      }
    }

    var atletBerPb = 0;
    var totalPb = 0;
    for (var k = 0; k < pbMapPerAtlet.length; k++) {
      var countPb = Object.keys(pbMapPerAtlet[k]).length;
      if (countPb > 0) atletBerPb++;
      totalPb += countPb;
    }

    var hasil = {
      totalAtlet: totalAtlet,
      atletBerPb: atletBerPb,
      totalPb: totalPb
    };
    try { cache.put(cacheKey, JSON.stringify(hasil), 300); } catch (ePut2) {}
    return hasil;
  } catch (err) {
    return { error: err.toString() };
  }
}

function getDaftarAtletWali(token) {
  var sesi;
  try {
    sesi = butuhPeran(token, ["pelatih", "wali"]);
  } catch (e) {
    return { error: e.message };
  }
  try {
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var sheetProfil = ss.getSheetByName("PROFIL_ATLET") || ss.getSheetByName("PROFIL");
    if (!sheetProfil) return [];

    var dataProfil = sheetProfil.getDataRange().getValues();
    if (dataProfil.length < 2) return [];

    var headersP = dataProfil[0];
    var idxPanggilan = getColumnIndex(headersP, ["NAMA_PANGGILAN", "PANGGILAN", "KEY"]);
    var idxLengkap = getColumnIndex(headersP, ["NAMA_LENGKAP", "NAMA LENGKAP", "NAMA SISWA", "NAMA"]);
    var idxTglLahir = getColumnIndex(headersP, ["TGL_LAHIR", "TANGGAL_LAHIR", "LAHIR", "TANGGAL LAHIR"]);
    if (idxPanggilan === -1) idxPanggilan = 0;
    if (idxLengkap === -1) idxLengkap = 1;
    if (idxTglLahir === -1) idxTglLahir = 3;
    var idxFoto = getColumnIndex(headersP, ["FOTO_BASE64", "FOTO", "AVATAR"]);
    if (idxFoto === -1) idxFoto = 6;
    var idxStatus = idxStatusProfil_(headersP);

    var kunciSesi = normalisasiNama(sesi.atletKey);
    var anakSendiriList = [];
    var lainnyaList = [];

    for (var i = 1; i < dataProfil.length; i++) {
      var row = dataProfil[i];
      var panggilan = String(row[idxPanggilan] || "").trim().toUpperCase();
      if (!panggilan) continue;
      if (isPendaftarMenunggu_(row, idxStatus)) continue;
      var lengkap = String(row[idxLengkap] || "").trim();
      var isAnakSendiri = (sesi.role === "pelatih")
        ? true
        : (normalisasiNama(panggilan) === kunciSesi || (lengkap !== "" && normalisasiNama(lengkap) === kunciSesi));

      var item = {
        panggilan: panggilan,
        lengkap: lengkap || panggilan,
        ku: hitungKUServer_(row[idxTglLahir]),
        foto: normalisasiUrlFoto(String(row[idxFoto] || "").trim()),
        isAnakSendiri: isAnakSendiri
      };
      if (isAnakSendiri) anakSendiriList.push(item);
      else lainnyaList.push(item);
    }

    return anakSendiriList.concat(lainnyaList);
  } catch (err) {
    return { error: err.toString() };
  }
}

// Peta foto atlet untuk pelatih: {PANGGILAN: "data:image/..."}.
// Dipisah dari getNamaAtletList agar foto base64 (besar) tidak masuk
// cache 100KB dan tidak memperlambat daftar atlet. Wali tidak perlu
// memanggil ini — fotonya sudah ada di getNamaAtletList (anak sendiri).
// Ubah isi kolom FOTO menjadi URL gambar yang bisa ditampilkan <img>.
// Menerima: link share Drive (file/d/ID/view, open?id=ID, uc?id=ID) ->
// thumbnail Drive; data-URL base64 atau URL gambar langsung diteruskan
// apa adanya. Syarat: file Drive harus dibagikan "Siapa saja yang
// memiliki link" — kalau tidak, thumbnail tidak akan tampil.
function normalisasiUrlFoto(nilai) {
  var s = String(nilai || "").trim();
  if (!s) return "";
  if (s.indexOf("data:") === 0) return s;
  var m = s.match(/drive\.google\.com\/file\/d\/([A-Za-z0-9_-]+)/)
    || s.match(/[?&]id=([A-Za-z0-9_-]{10,})/);
  if (m) return "https://drive.google.com/thumbnail?id=" + m[1] + "&sz=w400";
  return s;
}

function getFotoAtletMap(token) {
  var sesi;
  try {
    sesi = butuhPeran(token, ["pelatih"]);
  } catch (e) {
    return { error: e.message };
  }
  try {
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var sheetProfil = ss.getSheetByName("PROFIL_ATLET") || ss.getSheetByName("PROFIL");
    if (!sheetProfil) return {};
    var dataProfil = sheetProfil.getDataRange().getValues();
    if (dataProfil.length < 2) return {};
    var headersP = dataProfil[0];
    var idxPanggilan = getColumnIndex(headersP, ["NAMA_PANGGILAN", "PANGGILAN", "KEY"]);
    var idxFoto = getColumnIndex(headersP, ["FOTO_BASE64", "FOTO", "AVATAR"]);
    if (idxPanggilan === -1) idxPanggilan = 0;
    if (idxFoto === -1) idxFoto = 6;
    var idxStatus = idxStatusProfil_(headersP);
    var peta = {};
    for (var i = 1; i < dataProfil.length; i++) {
      if (isPendaftarMenunggu_(dataProfil[i], idxStatus)) continue;
      var panggilan = String(dataProfil[i][idxPanggilan] || "").trim().toUpperCase();
      var foto = String(dataProfil[i][idxFoto] || "").trim();
      if (panggilan && foto) peta[panggilan] = normalisasiUrlFoto(foto);
    }
    return peta;
  } catch (err) {
    return { error: err.toString() };
  }
}

// Internal: baca sheet PRESENSI_LATIHAN dan hitung statistik untuk
// satu atlet (pencocokan nama persis). Mengembalikan
// {totalSesi, hadir, izin, alpha, persen, riwayat10}.
function hitungPresensiAtlet(namaPanggilan, namaLengkap) {
  var hasil = { totalSesi: 0, hadir: 0, izin: 0, alpha: 0, persen: 0, riwayat10: [] };
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheet = ss.getSheetByName("PRESENSI_LATIHAN");
  if (!sheet) return hasil;
  var data = sheet.getDataRange().getDisplayValues();
  if (data.length < 2) return hasil;
  var headers = data[0];
  var idxTgl = getColumnIndex(headers, ["TANGGAL"]);
  var idxNama = getColumnIndex(headers, ["NAMA_ATLET", "NAMA"]);
  var idxStatus = getColumnIndex(headers, ["STATUS"]);
  var idxCatatan = getColumnIndex(headers, ["CATATAN"]);
  if (idxTgl === -1) idxTgl = 1;
  if (idxNama === -1) idxNama = 2;
  if (idxStatus === -1) idxStatus = 3;
  if (idxCatatan === -1) idxCatatan = 4;
  var kunci = normalisasiNama(namaPanggilan);
  var kunciLengkap = normalisasiNama(namaLengkap);
  var riwayat = [];
  for (var i = 1; i < data.length; i++) {
    var nm = normalisasiNama(data[i][idxNama]);
    if (nm !== kunci && nm !== kunciLengkap) continue;
    var st = String(data[i][idxStatus] || "").trim().toLowerCase();
    hasil.totalSesi++;
    if (st === "hadir") hasil.hadir++;
    else if (st === "izin") hasil.izin++;
    else if (st === "alpha") hasil.alpha++;
    riwayat.push({ rowIndex: i + 1, tanggal: formatTanggalStr(data[i][idxTgl]), namaAtlet: String(data[i][idxNama] || ""), status: String(data[i][idxStatus] || ""), catatan: String(data[i][idxCatatan] || "") });
  }
  // Persen 0 bila belum ada sesi (bukan 100).
  hasil.persen = hasil.totalSesi > 0 ? Math.round(hasil.hadir / hasil.totalSesi * 100) : 0;
  riwayat.reverse();
  hasil.riwayat10 = riwayat.slice(0, 10);
  return hasil;
}

// Internal: baca sheet PEMBAYARAN_SPP untuk satu atlet (pencocokan
// persis pada nama panggilan maupun nama lengkap).
function hitungSppAtlet(namaPanggilan, namaLengkap) {
  var hasil = { histori: [], statusBulanIni: "BELUM ADA" };
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheet = ss.getSheetByName("PEMBAYARAN_SPP");
  if (!sheet) return hasil;
  var data = sheet.getDataRange().getDisplayValues();
  if (data.length < 2) return hasil;
  var headers = data[0];
  var idxPanggilan = getColumnIndex(headers, ["NAMA PANGGILAN", "NAMA_PANGGILAN"]);
  var idxLengkap = getColumnIndex(headers, ["NAMA LENGKAP", "NAMA LENGKAP"]);
  var idxBulan = getColumnIndex(headers, ["BULAN TAHUN", "BULAN_TAHUN", "BULAN"]);
  var idxNominal = getColumnIndex(headers, ["NOMINAL"]);
  var idxStatus = getColumnIndex(headers, ["STATUS"]);
  var idxCatatan = getColumnIndex(headers, ["CATATAN"]);
  if (idxPanggilan === -1) idxPanggilan = 1;
  if (idxLengkap === -1) idxLengkap = 2;
  if (idxBulan === -1) idxBulan = 3;
  if (idxNominal === -1) idxNominal = 4;
  if (idxStatus === -1) idxStatus = 5;
  if (idxCatatan === -1) idxCatatan = 6;
  var kunci = normalisasiNama(namaPanggilan);
  var kunciLengkap = normalisasiNama(namaLengkap);
  var histori = [];
  var sekarang = new Date();
  var bulanIni = namaBulanIndonesia(sekarang.getMonth()) + " " + sekarang.getFullYear();
  for (var i = 1; i < data.length; i++) {
    var p = normalisasiNama(data[i][idxPanggilan]);
    var l = normalisasiNama(data[i][idxLengkap]);
    if (p !== kunci && l !== kunciLengkap && p !== kunciLengkap && l !== kunci) continue;
    histori.push({
      rowIndex: i + 1,
      namaPanggilan: String(data[i][idxPanggilan] || ""),
      namaLengkap: String(data[i][idxLengkap] || ""),
      bulanTahun: formatBulanTahunIndonesia(data[i][idxBulan]),
      nominal: data[i][idxNominal],
      status: String(data[i][idxStatus] || ""),
      catatan: String(data[i][idxCatatan] || "")
    });
  }
  histori.reverse();
  hasil.histori = histori;
  for (var j = 0; j < histori.length; j++) {
    if (normalisasiNama(histori[j].bulanTahun) === normalisasiNama(bulanIni)) {
      hasil.statusBulanIni = histori[j].status || "BELUM ADA";
      break;
    }
  }
  return hasil;
}

function getAthleteData(token, namaPanggilan) {
  var sesi;
  try {
    sesi = butuhPeran(token, ["pelatih", "wali"]);
  } catch (e) {
    return { error: e.message };
  }
  if (sesi.role === "wali") {
    var profilWali = cariProfilAtletByKey_(sesi.atletKey);
    var kunciSesi = normalisasiNama(sesi.atletKey);
    var kunciP = profilWali ? normalisasiNama(profilWali.panggilan) : "";
    var kunciL = profilWali ? normalisasiNama(profilWali.lengkap) : "";
    var keyReq = normalisasiNama(namaPanggilan);
    var cocokMilikWali = keyReq && (keyReq === kunciSesi || (kunciP && keyReq === kunciP) || (kunciL && keyReq === kunciL));
    if (!cocokMilikWali) {
      return { error: "AKSES_DITOLAK" };
    }
  }
  try {
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var sheetProfil = ss.getSheetByName("PROFIL_ATLET") || ss.getSheetByName("PROFIL");
    var sheetWaktu = ss.getSheetByName("LOG_WAKTU") || ss.getSheetByName("DATABASE_ACS");
    var sheetKarakter = ss.getSheetByName("EVALUASI_KARAKTER") || ss.getSheetByName("KARAKTER");

    var keyNama = String(namaPanggilan || "").trim().toUpperCase();
    var keyNorm = normalisasiNama(namaPanggilan);

    var profilObj = { namaPanggilan: keyNama, namaLengkap: keyNama, gender: "-", tglLahir: "-", nisn: "-", nik: "-", fotoBase64: "", noHp: "" };

    if (sheetProfil) {
      var pData = sheetProfil.getDataRange().getValues();
      if (pData.length > 1) {
        var hP = pData[0].map(function(c) { return String(c || "").trim().toUpperCase(); });
        var idxP = getColumnIndex(hP, ["NAMA_PANGGILAN", "PANGGILAN", "KEY"]);
        var idxL = getColumnIndex(hP, ["NAMA_LENGKAP", "NAMA LENGKAP", "NAMA SISWA", "NAMA"]);
        var idxG = getColumnIndex(hP, ["GENDER", "JENIS_KELAMIN", "JK"]);
        var idxT = getColumnIndex(hP, ["TGL_LAHIR", "TANGGAL_LAHIR", "LAHIR", "TANGGAL LAHIR"]);
        var idxNs = getColumnIndex(hP, ["NISN"]);
        var idxNk = getColumnIndex(hP, ["NIK"]);
        var idxFt = getColumnIndex(hP, ["FOTO_BASE64", "FOTO", "AVATAR"]);
        var idxHp = getColumnIndex(hP, ["NOMOR HP", "NOMOR_HP", "NO_HP", "NO HP"]);

        if (idxP === -1) idxP = 0;
        if (idxL === -1) idxL = 1;
        if (idxG === -1) idxG = 2;
        if (idxT === -1) idxT = 3;
        if (idxNs === -1) idxNs = 4;
        if (idxNk === -1) idxNk = 5;
        if (idxFt === -1) idxFt = 6;
        if (idxHp === -1) idxHp = 7;

        var tz = ss.getSpreadsheetTimeZone();

        for (var i = 1; i < pData.length; i++) {
          var row = pData[i];
          var pVal = normalisasiNama(row[idxP]);
          if (pVal === keyNorm) {
            // Wali hanya boleh membuka rapot anaknya sendiri.
            if (!bolehAksesAtlet(sesi, row[idxP], row[idxL])) return { error: "AKSES_DITOLAK" };
            var rawTgl = row[idxT];
            var strTglFormatted = (rawTgl instanceof Date) ? Utilities.formatDate(rawTgl, tz, "dd/MM/yyyy") : formatTanggalStr(rawTgl);

            profilObj = {
              namaPanggilan: keyNama,
              namaLengkap: String(row[idxL] || keyNama).trim(),
              gender: String(row[idxG] || "-").trim(),
              tglLahir: strTglFormatted,
              nisn: (idxNs !== -1 && row[idxNs] !== undefined && row[idxNs] !== "") ? String(row[idxNs]).replace(/'/g, '').trim() : "-",
              nik: (idxNk !== -1 && row[idxNk] !== undefined && row[idxNk] !== "") ? String(row[idxNk]).replace(/'/g, '').trim() : "-",
              fotoBase64: (idxFt !== -1 && row[idxFt]) ? normalisasiUrlFoto(String(row[idxFt]).trim()) : "",
              noHp: (idxHp !== -1 && row[idxHp]) ? String(row[idxHp]).replace(/'/g, '').trim() : ""
            };
            break;
          }
        }
      }
    }

    // Bila profil tidak ditemukan dan pemanggil adalah wali, tolak
    // (wali tidak boleh menebak-nebak nama atlet lain).
    if (sesi.role === "wali" && !bolehAksesAtlet(sesi, namaPanggilan, profilObj.namaLengkap)) {
      return { error: "AKSES_DITOLAK" };
    }

    var riwayat = [];
    var bestTimes = {};
    if (sheetWaktu) {
      var wData = sheetWaktu.getDataRange().getDisplayValues();
      if (wData.length > 1) {
        var hW = wData[0];
        var idxWN = getColumnIndex(hW, ["NAMA_ATLET", "NAMA", "ATLET"]);
        var idxWNo = getColumnIndex(hW, ["NOMOR_LOMBA", "NOMOR", "EVENT"]);
        var idxWT = getColumnIndex(hW, ["TANGGAL", "TGL"]);
        var idxWW = getColumnIndex(hW, ["WAKTU", "CATATAN_WAKTU"]);
        var idxWS = getColumnIndex(hW, ["STATUS", "KATEGORI"]);

        if (idxWN === -1) idxWN = 0; if (idxWNo === -1) idxWNo = 1; if (idxWT === -1) idxWT = 2; if (idxWW === -1) idxWW = 3; if (idxWS === -1) idxWS = 4;

        for (var j = 1; j < wData.length; j++) {
          var wNama = normalisasiNama(wData[j][idxWN]);
          if (wNama === keyNorm) {
            var nomorStd = standarkanNomorLomba(String(wData[j][idxWNo] || "").trim());
            var tgl = formatTanggalStr(wData[j][idxWT]);
            var wkt = String(wData[j][idxWW] || "").trim();
            var st = String(wData[j][idxWS] || "Latihan").trim();

            var dtk = parseKeDetik(wkt);
            if (dtk > 0) {
              riwayat.push({ rowIndex: (j + 1), nomorLomba: nomorStd, tanggal: tgl, waktu: wkt, status: st });
              if (!bestTimes[nomorStd] || dtk < parseKeDetik(bestTimes[nomorStd])) {
                bestTimes[nomorStd] = wkt;
              }
            }
          }
        }
      }
    }

    var karakterObj = { disiplin: 80, fokus: 80, dayaJuang: 80, catatanPelatih: "Belum ada catatan." };
    if (sheetKarakter) {
      var kData = sheetKarakter.getDataRange().getDisplayValues();
      for (var k = kData.length - 1; k >= 1; k--) {
        var kNama = normalisasiNama(kData[k][0]);
        if (kNama === keyNorm) {
          karakterObj = {
            disiplin: Number(kData[k][1]) || 80,
            fokus: Number(kData[k][2]) || 80,
            dayaJuang: Number(kData[k][3]) || 80,
            catatanPelatih: String(kData[k][4] || "Belum ada catatan.")
          };
          break;
        }
      }
    }

    var presensi = hitungPresensiAtlet(profilObj.namaPanggilan, profilObj.namaLengkap);
    var spp = hitungSppAtlet(profilObj.namaPanggilan, profilObj.namaLengkap);

    return { profil: profilObj, riwayat: riwayat, bestTimes: bestTimes, karakter: karakterObj, presensi: presensi, spp: spp };
  } catch (err) {
    return { error: err.toString() };
  }
}

function simpanWaktuLatihan(token, paket) {
  var sesi;
  try {
    sesi = butuhPeran(token, ["pelatih"]);
  } catch (e) {
    return { error: e.message };
  }
  return denganLock(function() {
    try {
      paket.waktu = normalisasiFormatWaktu(paket.waktu);
      var detik = parseKeDetik(paket.waktu);
      var errValidasi = validasiWaktu(paket.nomorLomba, detik);
      if (errValidasi) return { error: errValidasi };

      var ss = SpreadsheetApp.getActiveSpreadsheet();
      var sheet = ss.getSheetByName("LOG_WAKTU") || ss.getSheetByName("DATABASE_ACS");
      if (!sheet) {
        sheet = ss.insertSheet("LOG_WAKTU");
        sheet.appendRow(["NAMA_ATLET", "NOMOR_LOMBA", "TANGGAL", "WAKTU", "STATUS"]);
      }

      if (paket.rowIndex && paket.rowIndex > 1) {
        sheet.getRange(paket.rowIndex, 1, 1, 5).setValues([[
          "'" + paket.namaAtlet.toUpperCase(),
          "'" + paket.nomorLomba,
          "'" + paket.tanggal,
          "'" + paket.waktu,
          "'" + paket.status
        ]]);
      } else {
        sheet.appendRow([
          "'" + paket.namaAtlet.toUpperCase(),
          "'" + paket.nomorLomba,
          "'" + paket.tanggal,
          "'" + paket.waktu,
          "'" + paket.status
        ]);
      }

      var waStatus = "Tidak dikirim (Checklist dimatikan)";
      if ((paket.kirimWa === true || paket.kirimWaAuto === true) && paket.noHpWali) {
        var pesanWA = "🏊‍♂️ *E-RAPOR DIGITAL ACS BANJARNEGARA*\n\n" +
                      "Halo Wali dari *" + paket.namaAtlet.toUpperCase() + "*,\n" +
                      "Berikut update rekor waktu terbaru:\n\n" +
                      "📌 *Nomor:* " + paket.nomorLomba + "\n" +
                      "⏱️ *Waktu:* " + paket.waktu + " detik\n" +
                      "📅 *Tanggal:* " + paket.tanggal + "\n" +
                      "🏷️ *Status:* " + paket.status + "\n\n" +
                      "DI AIR KITA JAYA! 💦";
        waStatus = kirimPesanFonnte(paket.noHpWali, pesanWA);
      }

      /* v13.6.2 — hapus cache daftar atlet supaya Hall of Fame + dashboard
         langsung menampilkan PB baru (sebelumnya cache 5 menit membuat HoF
         kosong sampai cache kedaluwarsa). */
      hapusCacheDaftarAtlet(paket.namaAtlet);
      return { success: "Berhasil menyimpan catatan waktu!", waStatus: waStatus };
    } catch (err) {
      return { error: err.toString() };
    }
  });
}

function hapusWaktuLatihan(token, rowIndex) {
  var sesi;
  try {
    sesi = butuhPeran(token, ["pelatih"]);
  } catch (e) {
    return { error: e.message };
  }
  return denganLock(function() {
    try {
      var ss = SpreadsheetApp.getActiveSpreadsheet();
      var sheet = ss.getSheetByName("LOG_WAKTU") || ss.getSheetByName("DATABASE_ACS");
      if (!sheet) return { error: "Sheet LOG_WAKTU tidak ditemukan!" };

      if (rowIndex && rowIndex > 1) {
        var namaHapus = String(sheet.getRange(rowIndex, 1).getValue() || "").trim();
        sheet.deleteRow(rowIndex);
        /* v13.6.2 — hapus cache daftar atlet (lihat simpanWaktuLatihan). */
        hapusCacheDaftarAtlet(namaHapus);
        return { success: "Berhasil menghapus data rekor waktu!" };
      }
      return { error: "Baris data tidak valid!" };
    } catch (err) {
      return { error: err.toString() };
    }
  });
}

/* v13.6 — opsi.dedupeLomba: saring duplikat lomba TANPA melihat tanggal.
   Dipakai jalur Import Masal. Alasan: hasil lomba yang sudah masuk sheet
   punya tanggal yang tidak bisa dipercaya (dulu diketik borongan, mis. semua
   TARUNAPWT2026 bertanggal 30/07/2026), jadi kunci lama (nama+nomor+tanggal
   +waktu) tidak menangkapnya. Aturan: (A) label lomba sama persis, atau
   (B) label umum (Kejuaraan/Latihan) di bulan yang sama. Sesi Latihan Cepat
   TIDAK memakai opsi ini (waktu latihan yang sama di hari berbeda itu sah). */
function simpanWaktuLatihanMasal(token, dataArray, opsi) {
  var sesi;
  try {
    sesi = butuhPeran(token, ["pelatih"]);
  } catch (e) {
    return { error: e.message };
  }
  return denganLock(function() {
    try {
      var ss = SpreadsheetApp.getActiveSpreadsheet();
      var sheet = ss.getSheetByName("LOG_WAKTU") || ss.getSheetByName("DATABASE_ACS");
      if (!sheet) {
        sheet = ss.insertSheet("LOG_WAKTU");
        sheet.appendRow(["NAMA_ATLET", "NOMOR_LOMBA", "TANGGAL", "WAKTU", "STATUS"]);
      }

      // Daftar nama atlet yang sah (pencocokan persis).
      var namaSah = {};
      var sheetProfil = ss.getSheetByName("PROFIL_ATLET") || ss.getSheetByName("PROFIL");
      if (sheetProfil) {
        var pData = sheetProfil.getDataRange().getDisplayValues();
        for (var p = 1; p < pData.length; p++) {
          var nm = normalisasiNama(pData[p][0]);
          if (nm) namaSah[nm] = true;
        }
      }

      // Kunci duplikat yang sudah ada: nama+nomor+tanggal+waktu.
      var kunciAda = {};
      var dataLama = sheet.getDataRange().getDisplayValues();
      if (dataLama.length > 1) {
        for (var l = 1; l < dataLama.length; l++) {
          var k = normalisasiNama(dataLama[l][0]) + "|" + standarkanNomorLomba(dataLama[l][1]) + "|" + formatTanggalStr(dataLama[l][2]) + "|" + String(dataLama[l][3] || "").trim();
          kunciAda[k] = true;
        }
      }

      // v13.6 — kunci lomba tanpa tanggal (hanya bila opsi.dedupeLomba).
      // kunciLombaA: nama|nomor|detik|status. kunciLombaB: nama|nomor|detik|yyyy-mm
      // (hanya untuk status umum Kejuaraan/Latihan).
      var dedupeLomba = !!(opsi && opsi.dedupeLomba);
      var kunciLombaA = {}, kunciLombaB = {};
      if (dedupeLomba && dataLama.length > 1) {
        for (var l2 = 1; l2 < dataLama.length; l2++) {
          var nm2 = normalisasiNama(dataLama[l2][0]);
          var nr2 = standarkanNomorLomba(dataLama[l2][1]).toUpperCase();
          var dt2 = parseKeDetik(dataLama[l2][3]);
          if (!nm2 || !nr2 || !(dt2 > 0)) continue;
          var dtk2 = dt2.toFixed(2);
          var st2 = String(dataLama[l2][4] || "").trim().toUpperCase();
          kunciLombaA[nm2 + "|" + nr2 + "|" + dtk2 + "|" + st2] = true;
          if (st2 === "KEJUARAAN" || st2 === "LATIHAN") {
            var tg2 = formatTanggalStr(dataLama[l2][2]);
            var mm2 = tg2.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
            if (mm2) kunciLombaB[nm2 + "|" + nr2 + "|" + dtk2 + "|" + mm2[3] + "-" + mm2[2]] = true;
          }
        }
      }

      var rowsToAppend = [];
      var rincianDitolak = [];
      var ditolak = 0;
      for (var i = 0; i < dataArray.length; i++) {
        var item = dataArray[i];
        item.waktu = normalisasiFormatWaktu(item.waktu);
        var namaNorm = normalisasiNama(item.namaAtlet);
        var nomorStd = standarkanNomorLomba(item.nomorLomba);
        var detik = parseKeDetik(item.waktu);
        var alasan = null;
        if (!namaSah[namaNorm]) {
          alasan = "Nama atlet tidak ditemukan di PROFIL_ATLET: " + item.namaAtlet;
        } else {
          var errW = validasiWaktu(item.nomorLomba, detik);
          if (errW) alasan = errW;
          else {
            var kunciBaru = namaNorm + "|" + nomorStd + "|" + formatTanggalStr(item.tanggal) + "|" + String(item.waktu || "").trim();
            if (kunciAda[kunciBaru]) alasan = "Duplikat: " + item.namaAtlet + " " + nomorStd + " " + item.tanggal + " " + item.waktu + " sudah ada.";
            else kunciAda[kunciBaru] = true;
            if (!alasan && dedupeLomba) {
              var stItem = String(item.status || "").trim().toUpperCase();
              var kA = namaNorm + "|" + nomorStd.toUpperCase() + "|" + detik.toFixed(2) + "|" + stItem;
              var blnItem = "";
              var tgItem = formatTanggalStr(item.tanggal);
              var mmItem = tgItem.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
              if (mmItem) blnItem = mmItem[3] + "-" + mmItem[2];
              var kB = namaNorm + "|" + nomorStd.toUpperCase() + "|" + detik.toFixed(2) + "|" + blnItem;
              if (kunciLombaA[kA]) alasan = "Duplikat lomba: " + item.namaAtlet + " " + nomorStd + " " + item.waktu + " sudah ada (" + item.status + ").";
              else if (blnItem && kunciLombaB[kB]) alasan = "Duplikat lomba: " + item.namaAtlet + " " + nomorStd + " " + item.waktu + " sudah ada di bulan yang sama.";
              else kunciLombaA[kA] = true;
            }
          }
        }
        if (alasan) {
          ditolak++;
          rincianDitolak.push({ baris: i + 1, namaAtlet: item.namaAtlet, nomorLomba: item.nomorLomba, alasan: alasan });
        } else {
          rowsToAppend.push([
            "'" + String(item.namaAtlet).toUpperCase(),
            "'" + item.nomorLomba,
            "'" + item.tanggal,
            "'" + item.waktu,
            "'" + item.status
          ]);
        }
      }

      if (rowsToAppend.length > 0) {
        sheet.getRange(sheet.getLastRow() + 1, 1, rowsToAppend.length, 5).setValues(rowsToAppend);
        /* v13.6.2 — hapus cache daftar atlet (lihat simpanWaktuLatihan). */
        var namaUnik = {};
        dataArray.forEach(function(it){ if (it.namaAtlet) namaUnik[it.namaAtlet] = true; });
        Object.keys(namaUnik).forEach(function(nm){ hapusCacheDaftarAtlet(nm); });
      }

      return { success: true, disimpan: rowsToAppend.length, ditolak: ditolak, rincianDitolak: rincianDitolak };
    } catch (err) {
      return { error: err.toString() };
    }
  });
}

/* v13.6 — Kunci dedupe lomba untuk pre-check import (baca saja, pelatih).
   kunciA: NAMA|NOMOR|DETIK|STATUS (semua baris, detik>0).
   kunciB: NAMA|NOMOR|DETIK|YYYY-MM, hanya untuk status umum (Kejuaraan/Latihan).
   Dipakai klien untuk menyaring preview sebelum simpan; server tetap
   menyaring ulang saat simpan (dedupeLomba). Sengaja melempar bila bukan
   pelatih, supaya klien tahu pre-check gagal dan memakai jalur cadangan. */
function ambilKunciWaktuAda(token) {
  butuhPeran(token, ["pelatih"]);
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheet = ss.getSheetByName("LOG_WAKTU") || ss.getSheetByName("DATABASE_ACS");
  var outA = {}, outB = {};
  if (sheet) {
    var data = sheet.getDataRange().getDisplayValues();
    for (var l = 1; l < data.length; l++) {
      var nama = normalisasiNama(data[l][0]);
      var nomor = standarkanNomorLomba(data[l][1]).toUpperCase();
      var detik = parseKeDetik(data[l][3]);
      if (!nama || !nomor || !(detik > 0)) continue;
      var dtk = detik.toFixed(2);
      var status = String(data[l][4] || "").trim().toUpperCase();
      outA[nama + "|" + nomor + "|" + dtk + "|" + status] = true;
      if (status === "KEJUARAAN" || status === "LATIHAN") {
        var tglStr = formatTanggalStr(data[l][2]);
        var m = tglStr.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
        if (m) outB[nama + "|" + nomor + "|" + dtk + "|" + m[3] + "-" + m[2]] = true;
      }
    }
  }
  return { kunciA: Object.keys(outA), kunciB: Object.keys(outB) };
}

function simpanProfilAtlet(token, paket) {
  var sesi;
  try {
    sesi = butuhPeran(token, ["pelatih"]);
  } catch (e) {
    return { error: e.message };
  }
  return denganLock(function() {
    try {
      var ss = SpreadsheetApp.getActiveSpreadsheet();
      var sheet = ss.getSheetByName("PROFIL_ATLET") || ss.getSheetByName("PROFIL");
      if (!sheet) {
        sheet = ss.insertSheet("PROFIL_ATLET");
        sheet.appendRow(["NAMA_PANGGILAN", "NAMA_LENGKAP", "GENDER", "TGL_LAHIR", "NISN", "NIK", "FOTO_BASE64", "NOMOR HP"]);
      }

      var keyNama = String(paket.namaPanggilan || "").toUpperCase().trim();
      var keyNorm = normalisasiNama(paket.namaPanggilan);
      var data = sheet.getDataRange().getDisplayValues();
      var foundIndex = -1;

      for (var i = 1; i < data.length; i++) {
        var itemNorm = normalisasiNama(data[i][0]);
        if (itemNorm === keyNorm) {
          foundIndex = i + 1;
          break;
        }
      }

      var rowContent = [
        "'" + keyNama,
        "'" + paket.namaLengkap,
        "'" + paket.gender,
        "'" + paket.tglLahir,
        "'" + (paket.nisn ? String(paket.nisn).replace(/'/g, '').trim() : ""),
        "'" + (paket.nik ? String(paket.nik).replace(/'/g, '').trim() : ""),
        paket.fotoBase64 || "",
        "'" + (paket.noHp ? String(paket.noHp).replace(/'/g, '').trim() : "")
      ];

      if (foundIndex > 0) {
        sheet.getRange(foundIndex, 1, 1, rowContent.length).setValues([rowContent]);
      } else {
        sheet.appendRow(rowContent);
      }

      hapusCacheDaftarAtlet(keyNama);
      return { success: "Profil atlet " + keyNama + " berhasil disimpan!" };
    } catch (err) {
      return { error: err.toString() };
    }
  });
}

function simpanCatatanKarakter(token, paket) {
  var sesi;
  try {
    sesi = butuhPeran(token, ["pelatih"]);
  } catch (e) {
    return { error: e.message };
  }
  return denganLock(function() {
    try {
      var ss = SpreadsheetApp.getActiveSpreadsheet();
      var sheet = ss.getSheetByName("EVALUASI_KARAKTER") || ss.getSheetByName("KARAKTER");
      if (!sheet) {
        sheet = ss.insertSheet("EVALUASI_KARAKTER");
        sheet.appendRow(["NAMA_ATLET", "DISIPLIN", "FOKUS", "DAYA_JUANG", "CATATAN_PELATIH"]);
      }
      // Update baris yang sudah ada untuk atlet ini; bila belum ada,
      // baru append. Pencocokan nama persis.
      var keyNorm = normalisasiNama(paket.namaAtlet);
      var data = sheet.getDataRange().getDisplayValues();
      var foundIndex = -1;
      for (var i = 1; i < data.length; i++) {
        if (normalisasiNama(data[i][0]) === keyNorm) { foundIndex = i + 1; break; }
      }
      var rowContent = ["'" + String(paket.namaAtlet || "").toUpperCase(), paket.disiplin, paket.fokus, paket.dayaJuang, "'" + paket.catatanPelatih];
      if (foundIndex > 0) {
        sheet.getRange(foundIndex, 1, 1, rowContent.length).setValues([rowContent]);
      } else {
        sheet.appendRow(rowContent);
      }
      return { success: "Evaluasi karakter berhasil disimpan!" };
    } catch (err) {
      return { error: err.toString() };
    }
  });
}

// ====================================================
// MODUL BUKU ACARA & PENDAFTARAN LOMBA (REKAP A3)
// ====================================================

function simpanAnalisisBukuAcara(token, eventName, dataJadwal) {
  var sesi;
  try {
    sesi = butuhPeran(token, ["pelatih"]);
  } catch (e) {
    return { error: e.message };
  }
  return denganLock(function() {
    try {
      var ss = SpreadsheetApp.getActiveSpreadsheet();
      var sheet = ss.getSheetByName("BUKU_ACARA_JADWAL");

      if (!sheet) {
        sheet = ss.insertSheet("BUKU_ACARA_JADWAL");
        sheet.appendRow(["TIMESTAMP", "NAMA_EVENT", "NO_ACARA", "NAMA_ACARA", "HEAT_SERI", "LANE_LINTASAN", "NAMA_ATLET", "KLUB", "ENTRY_TIME"]);
        sheet.getRange("A1:I1").setFontWeight("bold").setBackground("#0f1a30").setFontColor("#00d4b2");
      }

      var timestamp = new Date();
      var rowsToAppend = [];

      for (var i = 0; i < dataJadwal.length; i++) {
        var item = dataJadwal[i];
        rowsToAppend.push([
          timestamp,
          "'" + eventName,
          "'" + item.noAcara,
          "'" + item.namaAcara,
          "'" + item.heat,
          "'" + item.lane,
          "'" + item.namaAtlet.toUpperCase(),
          "'" + item.klub,
          "'" + item.entryTime
        ]);
      }

      if (rowsToAppend.length > 0) {
        sheet.getRange(sheet.getLastRow() + 1, 1, rowsToAppend.length, 9).setValues(rowsToAppend);
      }

      return { success: true, count: rowsToAppend.length };
    } catch (err) {
      return { error: err.toString() };
    }
  });
}

function getJadwalBukuAcara(token, eventName, namaAtletFilter) {
  var sesi;
  try {
    sesi = butuhPeran(token, ["pelatih", "wali"]);
  } catch (e) {
    return { error: e.message };
  }
  try {
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var sheet = ss.getSheetByName("BUKU_ACARA_JADWAL");
    if (!sheet) return [];

    var data = sheet.getDataRange().getDisplayValues();
    if (data.length < 2) return [];

    var result = [];
    var targetEv = String(eventName || "").trim().toLowerCase();
    // Wali hanya boleh melihat jadwal anaknya sendiri: filter
    // dipaksa ke atletKey wali, apa pun yang diminta pemanggil.
    var targetAtlet = sesi.role === "wali" ? normalisasiNama(sesi.atletKey) : normalisasiNama(namaAtletFilter);

    for (var i = 1; i < data.length; i++) {
      var ev = String(data[i][1] || "").trim().toLowerCase();
      var atl = normalisasiNama(data[i][6]);

      var matchEv = (!targetEv || targetEv === "all" || ev === targetEv);
      var matchAtl = (!targetAtlet || atl === targetAtlet);

      if (matchEv && matchAtl) {
        result.push({
          timestamp: data[i][0],
          eventName: data[i][1],
          noAcara: data[i][2],
          namaAcara: data[i][3],
          heat: data[i][4],
          lane: data[i][5],
          namaAtlet: data[i][6],
          klub: data[i][7],
          entryTime: data[i][8]
        });
      }
    }
    return result;
  } catch (err) {
    return { error: err.toString() };
  }
}

function getDaftarEventBukuAcara(token) {
  var sesi;
  try {
    sesi = butuhPeran(token, ["pelatih", "wali"]);
  } catch (e) {
    return { error: e.message };
  }
  try {
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var sheet = ss.getSheetByName("BUKU_ACARA_JADWAL");
    if (!sheet) return [];

    var data = sheet.getDataRange().getDisplayValues();
    if (data.length < 2) return [];

    var listEvent = [];
    for (var i = 1; i < data.length; i++) {
      var rawEv = String(data[i][1] || "").replace(/^'/, '').trim();
      if (rawEv !== "") {
        var isExist = listEvent.some(function(item) { return item.toUpperCase() === rawEv.toUpperCase(); });
        if (!isExist) listEvent.push(rawEv);
      }
    }
    return listEvent;
  } catch (err) {
    return { error: err.toString() };
  }
}

function hapusBukuAcara(token, eventName) {
  var sesi;
  try {
    sesi = butuhPeran(token, ["pelatih"]);
  } catch (e) {
    return { error: e.message };
  }
  return denganLock(function() {
    try {
      var ss = SpreadsheetApp.getActiveSpreadsheet();
      var sheet = ss.getSheetByName("BUKU_ACARA_JADWAL");
      if (!sheet) return { error: "Sheet BUKU_ACARA_JADWAL tidak ditemukan!" };

      var data = sheet.getDataRange().getDisplayValues();
      var targetEv = String(eventName || "").trim().toLowerCase();

      for (var i = data.length - 1; i >= 1; i--) {
        var ev = String(data[i][1] || "").trim().toLowerCase();
        if (targetEv === "all" || ev === targetEv) {
          sheet.deleteRow(i + 1);
        }
      }
      return { success: "Buku Acara berhasil dihapus!" };
    } catch (err) {
      return { error: err.toString() };
    }
  });
}

// Sheet EVENT_LOMBA menyimpan metadata event yang dibuat pelatih
// (belum ada pendaftar): NAMA_EVENT, TANGGAL, LOKASI, KATEGORI,
// BIAYA_PER_NOMOR, DIBUAT_OLEH, TIMESTAMP.
function tambahEventLomba(token, paket) {
  var sesi;
  try {
    sesi = butuhPeran(token, ["pelatih"]);
  } catch (e) {
    return { error: e.message };
  }
  return denganLock(function() {
    try {
      var namaEvent = String((paket && paket.namaEvent) || "").trim();
      if (!namaEvent) return { error: "Nama event wajib diisi." };
      var ss = SpreadsheetApp.getActiveSpreadsheet();
      var sheet = ss.getSheetByName("EVENT_LOMBA");
      if (!sheet) {
        sheet = ss.insertSheet("EVENT_LOMBA");
        sheet.appendRow(["NAMA_EVENT", "TANGGAL", "LOKASI", "KATEGORI", "BIAYA_PER_NOMOR", "DIBUAT_OLEH", "TIMESTAMP"]);
      }
      var data = sheet.getDataRange().getDisplayValues();
      for (var i = 1; i < data.length; i++) {
        if (String(data[i][0] || "").trim().toLowerCase() === namaEvent.toLowerCase()) {
          return { error: "Event \"" + namaEvent + "\" sudah ada." };
        }
      }
      // Cek juga di PENDAFTARAN_LOMBA (event lama yang sudah ada pendaftar).
      var sheetP = ss.getSheetByName("PENDAFTARAN_LOMBA");
      if (sheetP) {
        var dataP = sheetP.getDataRange().getDisplayValues();
        for (var j = 1; j < dataP.length; j++) {
          if (String(dataP[j][0] || "").trim().toLowerCase() === namaEvent.toLowerCase()) {
            return { error: "Event \"" + namaEvent + "\" sudah ada (di pendaftaran lama)." };
          }
        }
      }
      var biaya = parseFloat(paket.biayaPerNomor) || 0;
      sheet.appendRow([namaEvent, String(paket.tanggal || ""), String(paket.lokasi || ""), String(paket.kategori || ""), biaya, sesi.username || sesi.atletKey || "pelatih", new Date()]);
      return { success: "Event \"" + namaEvent + "\" berhasil ditambahkan.", eventName: namaEvent };
    } catch (err) {
      return { error: err.toString() };
    }
  });
}

function getDaftarEventLomba(token) {
  var sesi;
  try {
    sesi = butuhPeran(token, ["pelatih", "wali"]);
  } catch (e) {
    return { error: e.message };
  }
  try {
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var listEvent = [];
    function tambahKeDaftar(nama) {
      var rawEv = String(nama || "").replace(/^'/, '').trim();
      if (rawEv === "") return;
      var isExist = listEvent.some(function(item) { return item.toUpperCase() === rawEv.toUpperCase(); });
      if (!isExist) listEvent.push(rawEv);
    }
    var sheet = ss.getSheetByName("PENDAFTARAN_LOMBA");
    if (sheet) {
      var data = sheet.getDataRange().getDisplayValues();
      for (var i = 1; i < data.length; i++) tambahKeDaftar(data[i][0]);
    }
    // + event yang dibuat pelatih tapi belum ada pendaftar (sheet EVENT_LOMBA).
    var sheetEv = ss.getSheetByName("EVENT_LOMBA");
    if (sheetEv) {
      var dataEv = sheetEv.getDataRange().getDisplayValues();
      for (var k = 1; k < dataEv.length; k++) tambahKeDaftar(dataEv[k][0]);
    }
    return listEvent;
  } catch (err) {
    return { error: err.toString() };
  }
}

// ====================================================
// PENDAFTARAN LOMBA MANDIRI WALI — TAHAP 1 (v13.7.0)
// ====================================================

function normalisasiLokasiEvent_(lokasi) {
  var s = String(lokasi || "").trim();
  if (/KOLAM\s+RRNANG/i.test(s)) {
    return "KOLAM RENANG SERULINGMAS BANJARNEGARA";
  }
  return s;
}

function cariProfilAtletByKey_(atletKey) {
  var kunci = normalisasiNama(atletKey);
  if (!kunci) return null;
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheetProfil = ss.getSheetByName("PROFIL_ATLET") || ss.getSheetByName("PROFIL");
  if (!sheetProfil) return null;
  var dataProfil = sheetProfil.getDataRange().getValues();
  if (dataProfil.length < 2) return null;
  var headersP = dataProfil[0];
  var idxPanggilan = getColumnIndex(headersP, ["NAMA_PANGGILAN", "PANGGILAN", "KEY"]);
  var idxLengkap = getColumnIndex(headersP, ["NAMA_LENGKAP", "NAMA LENGKAP", "NAMA SISWA", "NAMA"]);
  var idxGender = getColumnIndex(headersP, ["GENDER", "JENIS_KELAMIN", "JK"]);
  var idxTglLahir = getColumnIndex(headersP, ["TGL_LAHIR", "TANGGAL_LAHIR", "LAHIR", "TANGGAL LAHIR"]);
  var idxNoHp = getColumnIndex(headersP, ["NOMOR HP", "NOMOR_HP", "NO_HP", "NO HP", "NO_WA", "HP_WALI"]);
  if (idxPanggilan === -1) idxPanggilan = 0;
  if (idxLengkap === -1) idxLengkap = 1;
  if (idxGender === -1) idxGender = 2;
  if (idxTglLahir === -1) idxTglLahir = 3;
  if (idxNoHp === -1) idxNoHp = 7;

  var tz = ss.getSpreadsheetTimeZone();
  for (var i = 1; i < dataProfil.length; i++) {
    var row = dataProfil[i];
    var panggilan = String(row[idxPanggilan] || "").trim().toUpperCase();
    var lengkap = String(row[idxLengkap] || "").trim();
    if (normalisasiNama(panggilan) === kunci || (lengkap && normalisasiNama(lengkap) === kunci)) {
      var gender = String(row[idxGender] || "").trim();
      var gUp = gender.toUpperCase();
      var paPi = (gUp === "LAKI-LAKI" || gUp === "PA" || gUp === "L") ? "PA" : "PI";
      var rawTgl = row[idxTglLahir];
      var tglStr = (rawTgl instanceof Date) ? Utilities.formatDate(rawTgl, tz, "dd/MM/yyyy") : formatTanggalStr(rawTgl);
      var noHp = (idxNoHp !== -1) ? String(row[idxNoHp] || "").replace(/'/g, "").trim() : "";
      return {
        panggilan: panggilan,
        lengkap: lengkap || panggilan,
        gender: gender,
        paPi: paPi,
        tglLahir: tglStr,
        noHp: noHp
      };
    }
  }
  return null;
}

// Fungsi maintenance sekali jalan di Editor Apps Script (TIDAK diekspos di FUNGSI_DIIZINKAN).
function perbaikiTypoLokasiEventLomba() {
  return denganLock(function() {
    try {
      var ss = SpreadsheetApp.getActiveSpreadsheet();
      var sheet = ss.getSheetByName("EVENT_LOMBA");
      if (!sheet) return { updated: 0, message: "Sheet EVENT_LOMBA tidak ditemukan." };
      var data = sheet.getDataRange().getDisplayValues();
      if (data.length < 2) return { updated: 0, message: "Sheet EVENT_LOMBA kosong." };
      var headers = data[0];
      var idxLokasi = getColumnIndex(headers, ["LOKASI"]);
      if (idxLokasi === -1) idxLokasi = 2;
      var updated = 0;
      for (var i = 1; i < data.length; i++) {
        var val = String(data[i][idxLokasi] || "");
        if (/KOLAM\s+RRNANG/i.test(val)) {
          sheet.getRange(i + 1, idxLokasi + 1).setValue("KOLAM RENANG SERULINGMAS BANJARNEGARA");
          updated++;
        }
      }
      Logger.log("perbaikiTypoLokasiEventLomba updated: " + updated);
      return { success: "Perbaikan typo lokasi selesai.", updated: updated };
    } catch (err) {
      return { error: err.toString() };
    }
  });
}

function parseTanggalEventKeYmd_(str) {
  var s = String(str || "").trim();
  if (!s) return "";
  var iso = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (iso) {
    return iso[1] + "-" + ("0" + iso[2]).slice(-2) + "-" + ("0" + iso[3]).slice(-2);
  }
  var dmy = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/);
  if (dmy) {
    return dmy[3] + "-" + ("0" + dmy[2]).slice(-2) + "-" + ("0" + dmy[1]).slice(-2);
  }
  return "";
}

function getDaftarEventLombaDetail(token) {
  try {
    butuhPeran(token, ["pelatih", "wali"]);
  } catch (e) {
    return { error: e.message };
  }
  try {
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var tz = ss.getSpreadsheetTimeZone();
    var todayYmd = Utilities.formatDate(new Date(), tz, "yyyy-MM-dd");
    var mapEvent = {};
    var orderKeys = [];

    var sheetEv = ss.getSheetByName("EVENT_LOMBA");
    if (sheetEv) {
      var dataEv = sheetEv.getDataRange().getDisplayValues();
      if (dataEv.length > 1) {
        var hEv = dataEv[0];
        var idxNama = getColumnIndex(hEv, ["NAMA_EVENT"]);
        var idxTgl = getColumnIndex(hEv, ["TANGGAL"]);
        var idxLok = getColumnIndex(hEv, ["LOKASI"]);
        var idxKat = getColumnIndex(hEv, ["KATEGORI"]);
        var idxBiaya = getColumnIndex(hEv, ["BIAYA_PER_NOMOR"]);
        if (idxNama === -1) idxNama = 0;
        if (idxTgl === -1) idxTgl = 1;
        if (idxLok === -1) idxLok = 2;
        if (idxKat === -1) idxKat = 3;
        if (idxBiaya === -1) idxBiaya = 4;

        for (var i = 1; i < dataEv.length; i++) {
          var namaEv = String(dataEv[i][idxNama] || "").replace(/^'/, "").trim();
          if (!namaEv) continue;
          var key = namaEv.toUpperCase();
          if (!mapEvent[key]) {
            var biaya = parseInt(String(dataEv[i][idxBiaya] || "").replace(/[^0-9]/g, ""), 10);
            if (isNaN(biaya)) biaya = 50000;
            mapEvent[key] = {
              namaEvent: namaEv,
              tanggal: String(dataEv[i][idxTgl] || "").replace(/^'/, "").trim(),
              lokasi: normalisasiLokasiEvent_(dataEv[i][idxLok]),
              kategori: String(dataEv[i][idxKat] || "Resmi").replace(/^'/, "").trim() || "Resmi",
              biayaPerNomor: biaya,
              jumlahPendaftar: 0,
              dariSheetEvent: true
            };
            orderKeys.push(key);
          }
        }
      }
    }

    var sheetP = ss.getSheetByName("PENDAFTARAN_LOMBA");
    if (sheetP) {
      var dataP = sheetP.getDataRange().getDisplayValues();
      for (var j = 1; j < dataP.length; j++) {
        var namaEvP = String(dataP[j][0] || "").replace(/^'/, "").trim();
        if (!namaEvP) continue;
        var keyP = namaEvP.toUpperCase();
        if (!mapEvent[keyP]) {
          var biayaP = parseInt(String(dataP[j][6] || "").replace(/[^0-9]/g, ""), 10);
          if (isNaN(biayaP)) biayaP = 50000;
          mapEvent[keyP] = {
            namaEvent: namaEvP,
            tanggal: "",
            lokasi: "",
            kategori: "Resmi",
            biayaPerNomor: biayaP,
            jumlahPendaftar: 0,
            dariSheetEvent: false
          };
          orderKeys.push(keyP);
        }
      }
    }

    // Hitung pendaftar unik per event (untuk daftar event pelatih & konfirmasi hapus).
    var sheetReg = ss.getSheetByName("PENDAFTARAN_LOMBA");
    if (sheetReg) {
      var dataReg = sheetReg.getDataRange().getDisplayValues();
      for (var r = 1; r < dataReg.length; r++) {
        var evReg = String(dataReg[r][0] || "").replace(/^'/, "").trim();
        if (!evReg) continue;
        var keyReg = evReg.toUpperCase();
        if (!mapEvent[keyReg]) continue;
        var atletReg = String(dataReg[r][1] || "").trim().toUpperCase();
        if (!mapEvent[keyReg]._atletSet) mapEvent[keyReg]._atletSet = {};
        if (atletReg) mapEvent[keyReg]._atletSet[atletReg] = true;
      }
      orderKeys.forEach(function(k) {
        var s = mapEvent[k]._atletSet;
        mapEvent[k].jumlahPendaftar = s ? Object.keys(s).length : 0;
        delete mapEvent[k]._atletSet;
      });
    }

    var upcoming = [];
    var others = [];
    orderKeys.forEach(function(k, idx) {
      var obj = mapEvent[k];
      var ymd = parseTanggalEventKeYmd_(obj.tanggal);
      if (ymd && ymd >= todayYmd) {
        upcoming.push({ obj: obj, ymd: ymd, idx: idx });
      } else {
        others.push({ obj: obj, ymd: ymd, idx: idx });
      }
    });

    upcoming.sort(function(a, b) {
      if (a.ymd !== b.ymd) return a.ymd < b.ymd ? -1 : 1;
      return a.idx - b.idx;
    });
    others.sort(function(a, b) {
      if (a.obj.dariSheetEvent !== b.obj.dariSheetEvent) {
        return a.obj.dariSheetEvent ? -1 : 1;
      }
      if (a.ymd && b.ymd && a.ymd !== b.ymd) return a.ymd > b.ymd ? -1 : 1;
      return a.idx - b.idx;
    });

    return upcoming.concat(others).map(function(wrap) { return wrap.obj; });
  } catch (err) {
    return { error: err.toString() };
  }
}

function getPendaftaranLombaWali(token, filterEvent) {
  var sesi;
  try {
    sesi = butuhPeran(token, ["wali"]);
  } catch (e) {
    return { error: e.message };
  }
  try {
    var profil = cariProfilAtletByKey_(sesi.atletKey);
    var kunciSesi = normalisasiNama(sesi.atletKey);
    var kunciPanggilan = profil ? normalisasiNama(profil.panggilan) : "";
    var kunciLengkap = profil ? normalisasiNama(profil.lengkap) : "";
    var namaDefault = profil ? profil.lengkap : String(sesi.atletKey || "");

    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var sheetPendaftaran = ss.getSheetByName("PENDAFTARAN_LOMBA");
    if (!sheetPendaftaran) return [];

    var data = sheetPendaftaran.getDataRange().getDisplayValues();
    if (data.length < 2) return [];

    var filterEvNorm = (filterEvent && filterEvent !== "all") ? String(filterEvent).trim().toLowerCase() : "";
    var consolidatedMap = {};

    for (var i = 1; i < data.length; i++) {
      var namaEvent = String(data[i][0] || "").replace(/^'/, "").trim();
      if (!namaEvent) continue;
      if (filterEvNorm && namaEvent.toLowerCase() !== filterEvNorm) continue;

      var rawNama = String(data[i][1] || "").replace(/^'/, "").trim();
      var rawNorm = normalisasiNama(rawNama);
      var cocokAnak = (rawNorm === kunciSesi) ||
        (kunciPanggilan && rawNorm === kunciPanggilan) ||
        (kunciLengkap && rawNorm === kunciLengkap);
      if (!cocokAnak) continue;

      var evKey = namaEvent.toUpperCase();
      var rawNomorStr = String(data[i][4] || "").replace(/^'/, "").trim();
      var arrNomor = rawNomorStr ? rawNomorStr.split(",").map(function(s) { return s.trim(); }).filter(function(s) { return s !== ""; }) : [];

      if (!consolidatedMap[evKey]) {
        consolidatedMap[evKey] = {
          namaEvent: namaEvent,
          namaAtlet: namaDefault || rawNama,
          tglLahir: String(data[i][2] || "").replace(/^'/, "") || (profil ? profil.tglLahir : "-"),
          paPi: String(data[i][3] || "").replace(/^'/, "") || (profil ? profil.paPi : "-"),
          nomorSet: [],
          biayaPerNomor: parseInt(String(data[i][6] || "").replace(/[^0-9]/g, ""), 10) || 50000,
          statusBayar: String(data[i][8] || "").replace(/^'/, "") || "Belum Lunas",
          tanggalInput: String(data[i][10] || "").replace(/^'/, "") || "-"
        };
      }
      arrNomor.forEach(function(nomor) {
        var sudahAda = consolidatedMap[evKey].nomorSet.some(function(ex) {
          return ex.toLowerCase() === nomor.toLowerCase();
        });
        if (!sudahAda) consolidatedMap[evKey].nomorSet.push(nomor);
      });
    }

    var result = [];
    Object.keys(consolidatedMap).forEach(function(k) {
      var item = consolidatedMap[k];
      var totalNomor = item.nomorSet.length;
      result.push({
        namaEvent: item.namaEvent,
        namaAtlet: item.namaAtlet,
        tglLahir: item.tglLahir,
        paPi: item.paPi,
        nomorDiikuti: item.nomorSet.join(", "),
        nomorList: item.nomorSet.slice(),
        totalNomor: totalNomor,
        biayaPerNomor: item.biayaPerNomor,
        totalBiaya: totalNomor * item.biayaPerNomor,
        statusBayar: item.statusBayar,
        tanggalInput: item.tanggalInput
      });
    });

    return result;
  } catch (err) {
    return { error: err.toString() };
  }
}

function simpanPendaftaranLombaWali(token, paket) {
  var sesi;
  try {
    sesi = butuhPeran(token, ["wali"]);
  } catch (e) {
    return { error: e.message };
  }
  if (!paket) return { error: "Data pendaftaran tidak valid." };

  var profil = cariProfilAtletByKey_(sesi.atletKey);
  if (!profil) {
    return { error: "Profil atlet untuk akun wali ini tidak ditemukan." };
  }

  var kunciSesi = normalisasiNama(sesi.atletKey);
  var kunciPanggilan = normalisasiNama(profil.panggilan);
  var kunciLengkap = normalisasiNama(profil.lengkap);

  function cocokMilikWali_(namaInput) {
    var n = normalisasiNama(namaInput);
    if (!n) return false;
    return n === kunciSesi || n === kunciPanggilan || n === kunciLengkap;
  }

  if (paket.namaAtlet && !cocokMilikWali_(paket.namaAtlet)) {
    return { error: "AKSES_DITOLAK: Wali hanya boleh mendaftarkan atlet milik akunnya sendiri." };
  }
  if (paket.namaLengkap && !cocokMilikWali_(paket.namaLengkap)) {
    return { error: "AKSES_DITOLAK: Wali hanya boleh mendaftarkan atlet milik akunnya sendiri." };
  }

  var targetEvent = String(paket.namaEvent || "").trim();
  if (!targetEvent) return { error: "Event lomba wajib dipilih." };

  var rawNomorArr = Array.isArray(paket.nomorDiikuti) ? paket.nomorDiikuti : [paket.nomorDiikuti];
  var inputNomorArr = [];
  rawNomorArr.forEach(function(n) {
    var clean = String(n || "").trim();
    if (!clean) return;
    var dup = inputNomorArr.some(function(ex) { return ex.toLowerCase() === clean.toLowerCase(); });
    if (!dup) inputNomorArr.push(clean);
  });
  if (inputNomorArr.length === 0) {
    return { error: "Pilih minimal 1 nomor lomba." };
  }

  return denganLock(function() {
    try {
      var ss = SpreadsheetApp.getActiveSpreadsheet();
      var tz = ss.getSpreadsheetTimeZone();

      var canonicalEvent = "";
      var biayaSatuan = null;

      var sheetEv = ss.getSheetByName("EVENT_LOMBA");
      if (sheetEv) {
        var dataEv = sheetEv.getDataRange().getDisplayValues();
        if (dataEv.length > 1) {
          var hEv = dataEv[0];
          var idxNamaEv = getColumnIndex(hEv, ["NAMA_EVENT"]);
          var idxBiayaEv = getColumnIndex(hEv, ["BIAYA_PER_NOMOR"]);
          if (idxNamaEv === -1) idxNamaEv = 0;
          if (idxBiayaEv === -1) idxBiayaEv = 4;
          for (var e = 1; e < dataEv.length; e++) {
            var evName = String(dataEv[e][idxNamaEv] || "").replace(/^'/, "").trim();
            if (evName && evName.toLowerCase() === targetEvent.toLowerCase()) {
              canonicalEvent = evName;
              var bEv = parseInt(String(dataEv[e][idxBiayaEv] || "").replace(/[^0-9]/g, ""), 10);
              if (!isNaN(bEv)) biayaSatuan = bEv;
              break;
            }
          }
        }
      }

      var sheet = ss.getSheetByName("PENDAFTARAN_LOMBA");
      if (!canonicalEvent && sheet) {
        var dataCekP = sheet.getDataRange().getDisplayValues();
        for (var p = 1; p < dataCekP.length; p++) {
          var evNameP = String(dataCekP[p][0] || "").replace(/^'/, "").trim();
          if (evNameP && evNameP.toLowerCase() === targetEvent.toLowerCase()) {
            canonicalEvent = evNameP;
            var bP = parseInt(String(dataCekP[p][6] || "").replace(/[^0-9]/g, ""), 10);
            if (!isNaN(bP)) biayaSatuan = bP;
            break;
          }
        }
      }

      if (!canonicalEvent) {
        return { error: "Event lomba tidak ditemukan. Pilih event yang tersedia." };
      }
      if (biayaSatuan === null || isNaN(biayaSatuan)) biayaSatuan = 50000;

      if (!sheet) {
        sheet = ss.insertSheet("PENDAFTARAN_LOMBA");
        sheet.appendRow(["NAMA_EVENT", "NAMA_ATLET", "TGL_LAHIR", "PA_PI", "NOMOR_DIIKUTI", "TOTAL_NOMOR", "BIAYA_PER_NOMOR", "TOTAL_BIAYA", "STATUS_BAYAR", "NO_HP_WALI", "TGL_INPUT"]);
      }

      var data = sheet.getDataRange().getDisplayValues();
      var existingRowIdx = -1;
      var existingNomorArr = [];

      for (var i = 1; i < data.length; i++) {
        var ev = String(data[i][0] || "").replace(/^'/, "").trim();
        var nm = normalisasiNama(String(data[i][1] || "").replace(/^'/, ""));
        if (ev.toLowerCase() === canonicalEvent.toLowerCase() && (nm === kunciLengkap || nm === kunciPanggilan)) {
          existingRowIdx = i + 1;
          var rawNomor = String(data[i][4] || "").replace(/^'/, "").trim();
          if (rawNomor) {
            existingNomorArr = rawNomor.split(",").map(function(s) { return s.trim(); }).filter(function(s) { return s !== ""; });
          }
          break;
        }
      }

      var nomorDuplikat = [];
      var nomorBaruValid = [];
      inputNomorArr.forEach(function(nomor) {
        var sudahAda = existingNomorArr.some(function(ex) { return ex.toLowerCase() === nomor.toLowerCase(); });
        if (sudahAda) nomorDuplikat.push(nomor);
        else nomorBaruValid.push(nomor);
      });

      if (existingRowIdx > 0 && nomorBaruValid.length === 0) {
        return {
          error: "Atlet " + profil.lengkap + " sudah terdaftar di semua nomor tersebut pada event " + canonicalEvent + "."
        };
      }

      var finalNomorSet = existingNomorArr.concat(nomorBaruValid);
      var nomorStrFinal = finalNomorSet.join(", ");
      var hitungTotalNomor = finalNomorSet.length;
      var totalBiayaFinal = hitungTotalNomor * biayaSatuan;
      var currentStatusBayar = (existingRowIdx > 0 && data[existingRowIdx - 1][8])
        ? String(data[existingRowIdx - 1][8]).replace(/^'/, "").trim() || "Belum Lunas"
        : "Belum Lunas";
      var tglInputStr = Utilities.formatDate(new Date(), tz, "dd/MM/yyyy");

      var rowContent = [
        "'" + canonicalEvent,
        "'" + profil.lengkap,
        "'" + profil.tglLahir,
        "'" + profil.paPi,
        "'" + nomorStrFinal,
        hitungTotalNomor,
        biayaSatuan,
        totalBiayaFinal,
        "'" + currentStatusBayar,
        "'" + (profil.noHp || ""),
        "'" + tglInputStr
      ];

      if (existingRowIdx > 0) {
        sheet.getRange(existingRowIdx, 1, 1, rowContent.length).setValues([rowContent]);
      } else {
        sheet.appendRow(rowContent);
      }

      var msgSuccess = "Pendaftaran mandiri berhasil disimpan untuk " + profil.lengkap + " (" + hitungTotalNomor + " nomor).";
      if (nomorDuplikat.length > 0) {
        msgSuccess += " Catatan: nomor " + nomorDuplikat.join(", ") + " sudah terdaftar sebelumnya.";
      }

      return {
        success: msgSuccess,
        eventNameSaved: canonicalEvent,
        totalNomor: hitungTotalNomor,
        biayaPerNomor: biayaSatuan,
        totalBiaya: totalBiayaFinal
      };
    } catch (err) {
      return { error: err.toString() };
    }
  });
}

// ====================================================
// PENDAFTARAN LOMBA MANDIRI WALI & KOREKSI PELATIH — TAHAP 2 (v13.7.0)
// ====================================================

function ubahPendaftaranLombaWali(token, paket) {
  var sesi;
  try {
    sesi = butuhPeran(token, ["wali"]);
  } catch (e) {
    return { error: e.message };
  }
  if (!paket) return { error: "Data pendaftaran tidak valid." };

  var profil = cariProfilAtletByKey_(sesi.atletKey);
  if (!profil) {
    return { error: "Profil atlet untuk akun wali ini tidak ditemukan." };
  }

  var kunciSesi = normalisasiNama(sesi.atletKey);
  var kunciPanggilan = normalisasiNama(profil.panggilan);
  var kunciLengkap = normalisasiNama(profil.lengkap);

  function cocokMilikWali_(namaInput) {
    var n = normalisasiNama(namaInput);
    if (!n) return false;
    return n === kunciSesi || n === kunciPanggilan || n === kunciLengkap;
  }

  if (paket.namaAtlet && !cocokMilikWali_(paket.namaAtlet)) {
    return { error: "AKSES_DITOLAK: Wali hanya boleh mengubah pendaftaran atlet milik akunnya sendiri." };
  }
  if (paket.namaLengkap && !cocokMilikWali_(paket.namaLengkap)) {
    return { error: "AKSES_DITOLAK: Wali hanya boleh mengubah pendaftaran atlet milik akunnya sendiri." };
  }

  var targetEvent = String(paket.namaEvent || "").trim();
  if (!targetEvent) return { error: "Event lomba wajib dipilih." };

  var rawNomorArr = Array.isArray(paket.nomorDiikuti) ? paket.nomorDiikuti : [paket.nomorDiikuti];
  var inputNomorArr = [];
  rawNomorArr.forEach(function(n) {
    var clean = String(n || "").trim();
    if (!clean) return;
    var dup = inputNomorArr.some(function(ex) { return ex.toLowerCase() === clean.toLowerCase(); });
    if (!dup) inputNomorArr.push(clean);
  });
  if (inputNomorArr.length === 0) {
    return { error: "Pilih minimal 1 nomor lomba." };
  }

  return denganLock(function() {
    try {
      var ss = SpreadsheetApp.getActiveSpreadsheet();
      var tz = ss.getSpreadsheetTimeZone();

      var canonicalEvent = "";
      var biayaSatuan = null;

      var sheetEv = ss.getSheetByName("EVENT_LOMBA");
      if (sheetEv) {
        var dataEv = sheetEv.getDataRange().getDisplayValues();
        if (dataEv.length > 1) {
          var hEv = dataEv[0];
          var idxNamaEv = getColumnIndex(hEv, ["NAMA_EVENT"]);
          var idxBiayaEv = getColumnIndex(hEv, ["BIAYA_PER_NOMOR"]);
          if (idxNamaEv === -1) idxNamaEv = 0;
          if (idxBiayaEv === -1) idxBiayaEv = 4;
          for (var e = 1; e < dataEv.length; e++) {
            var evName = String(dataEv[e][idxNamaEv] || "").replace(/^'/, "").trim();
            if (evName && evName.toLowerCase() === targetEvent.toLowerCase()) {
              canonicalEvent = evName;
              var bEv = parseInt(String(dataEv[e][idxBiayaEv] || "").replace(/[^0-9]/g, ""), 10);
              if (!isNaN(bEv)) biayaSatuan = bEv;
              break;
            }
          }
        }
      }

      var sheet = ss.getSheetByName("PENDAFTARAN_LOMBA");
      if (!sheet) return { error: "Pendaftaran untuk event " + targetEvent + " tidak ditemukan." };

      var data = sheet.getDataRange().getDisplayValues();
      if (!canonicalEvent) {
        for (var p = 1; p < data.length; p++) {
          var evNameP = String(data[p][0] || "").replace(/^'/, "").trim();
          if (evNameP && evNameP.toLowerCase() === targetEvent.toLowerCase()) {
            canonicalEvent = evNameP;
            var bP = parseInt(String(data[p][6] || "").replace(/[^0-9]/g, ""), 10);
            if (!isNaN(bP)) biayaSatuan = bP;
            break;
          }
        }
      }
      if (!canonicalEvent) {
        return { error: "Event lomba tidak ditemukan. Pilih event yang tersedia." };
      }

      var existingRowIdx = -1;
      for (var i = 1; i < data.length; i++) {
        var ev = String(data[i][0] || "").replace(/^'/, "").trim();
        var nm = normalisasiNama(String(data[i][1] || "").replace(/^'/, ""));
        if (ev.toLowerCase() === canonicalEvent.toLowerCase() && (nm === kunciLengkap || nm === kunciPanggilan || nm === kunciSesi)) {
          existingRowIdx = i + 1;
          if (biayaSatuan === null || isNaN(biayaSatuan)) {
            var bRow = parseInt(String(data[i][6] || "").replace(/[^0-9]/g, ""), 10);
            if (!isNaN(bRow)) biayaSatuan = bRow;
          }
          break;
        }
      }
      if (existingRowIdx === -1) {
        return { error: "Pendaftaran untuk event " + canonicalEvent + " tidak ditemukan." };
      }
      if (biayaSatuan === null || isNaN(biayaSatuan)) biayaSatuan = 50000;

      var nomorStrFinal = inputNomorArr.join(", ");
      var hitungTotalNomor = inputNomorArr.length;
      var totalBiayaFinal = hitungTotalNomor * biayaSatuan;
      var tglInputStr = Utilities.formatDate(new Date(), tz, "dd/MM/yyyy");

      sheet.getRange(existingRowIdx, 5, 1, 4).setValues([[
        "'" + nomorStrFinal,
        hitungTotalNomor,
        biayaSatuan,
        totalBiayaFinal
      ]]);
      sheet.getRange(existingRowIdx, 11).setValue("'" + tglInputStr);

      return {
        success: "Pendaftaran " + profil.lengkap + " pada " + canonicalEvent + " berhasil diubah (" + hitungTotalNomor + " nomor).",
        eventNameSaved: canonicalEvent,
        totalNomor: hitungTotalNomor,
        biayaPerNomor: biayaSatuan,
        totalBiaya: totalBiayaFinal
      };
    } catch (err) {
      return { error: err.toString() };
    }
  });
}

function batalPendaftaranLombaWali(token, paket) {
  var sesi;
  try {
    sesi = butuhPeran(token, ["wali"]);
  } catch (e) {
    return { error: e.message };
  }
  if (!paket) return { error: "Data pembatalan tidak valid." };

  var profil = cariProfilAtletByKey_(sesi.atletKey);
  if (!profil) {
    return { error: "Profil atlet untuk akun wali ini tidak ditemukan." };
  }

  var kunciSesi = normalisasiNama(sesi.atletKey);
  var kunciPanggilan = normalisasiNama(profil.panggilan);
  var kunciLengkap = normalisasiNama(profil.lengkap);

  function cocokMilikWali_(namaInput) {
    var n = normalisasiNama(namaInput);
    if (!n) return false;
    return n === kunciSesi || n === kunciPanggilan || n === kunciLengkap;
  }

  if (paket.namaAtlet && !cocokMilikWali_(paket.namaAtlet)) {
    return { error: "AKSES_DITOLAK: Wali hanya boleh membatalkan pendaftaran atlet milik akunnya sendiri." };
  }
  if (paket.namaLengkap && !cocokMilikWali_(paket.namaLengkap)) {
    return { error: "AKSES_DITOLAK: Wali hanya boleh membatalkan pendaftaran atlet milik akunnya sendiri." };
  }

  var targetEvent = String(paket.namaEvent || "").trim();
  if (!targetEvent) return { error: "Event lomba wajib dipilih." };

  return denganLock(function() {
    try {
      var ss = SpreadsheetApp.getActiveSpreadsheet();
      var sheet = ss.getSheetByName("PENDAFTARAN_LOMBA");
      if (!sheet) return { error: "Pendaftaran untuk event " + targetEvent + " tidak ditemukan." };

      var data = sheet.getDataRange().getDisplayValues();
      var deletedCount = 0;

      for (var i = data.length - 1; i >= 1; i--) {
        var ev = String(data[i][0] || "").replace(/^'/, "").trim();
        var nm = normalisasiNama(String(data[i][1] || "").replace(/^'/, ""));
        if (ev.toLowerCase() === targetEvent.toLowerCase() && (nm === kunciLengkap || nm === kunciPanggilan || nm === kunciSesi)) {
          sheet.deleteRow(i + 1);
          deletedCount++;
        }
      }

      if (deletedCount === 0) {
        return { error: "Pendaftaran untuk event " + targetEvent + " tidak ditemukan." };
      }

      return {
        success: "Pendaftaran " + profil.lengkap + " pada " + targetEvent + " berhasil dibatalkan.",
        deletedCount: deletedCount
      };
    } catch (err) {
      return { error: err.toString() };
    }
  });
}

function ubahPendaftaranLombaPelatih(token, paket) {
  try {
    butuhPeran(token, ["pelatih"]);
  } catch (e) {
    return { error: e.message };
  }
  if (!paket) return { error: "Data koreksi tidak valid." };

  var targetEvent = String(paket.namaEvent || "").trim();
  if (!targetEvent) return { error: "Nama event wajib diisi." };

  var rawKeyAtlet = String(paket.oldNamaAtlet || paket.namaAtlet || paket.namaLengkap || "").trim();
  if (!rawKeyAtlet) return { error: "Nama atlet wajib diisi." };

  var rawNomorArr = Array.isArray(paket.nomorDiikuti) ? paket.nomorDiikuti : [paket.nomorDiikuti];
  var inputNomorArr = [];
  rawNomorArr.forEach(function(n) {
    var clean = String(n || "").trim();
    if (!clean) return;
    var dup = inputNomorArr.some(function(ex) { return ex.toLowerCase() === clean.toLowerCase(); });
    if (!dup) inputNomorArr.push(clean);
  });
  if (inputNomorArr.length === 0) {
    return { error: "Pilih minimal 1 nomor lomba." };
  }

  var kandidatNama = {};
  function tambahKandidat_(s) {
    var n = normalisasiNama(s);
    if (n) kandidatNama[n] = true;
  }
  tambahKandidat_(paket.oldNamaAtlet);
  tambahKandidat_(paket.namaAtlet);
  tambahKandidat_(paket.namaLengkap);
  var profilCek = cariProfilAtletByKey_(rawKeyAtlet);
  if (profilCek) {
    tambahKandidat_(profilCek.panggilan);
    tambahKandidat_(profilCek.lengkap);
  }

  return denganLock(function() {
    try {
      var ss = SpreadsheetApp.getActiveSpreadsheet();
      var sheet = ss.getSheetByName("PENDAFTARAN_LOMBA");
      if (!sheet) return { error: "Sheet PENDAFTARAN_LOMBA tidak ditemukan." };

      var data = sheet.getDataRange().getDisplayValues();
      var existingRowIdx = -1;
      for (var i = 1; i < data.length; i++) {
        var ev = String(data[i][0] || "").replace(/^'/, "").trim();
        var nm = normalisasiNama(String(data[i][1] || "").replace(/^'/, ""));
        if (ev.toLowerCase() === targetEvent.toLowerCase() && kandidatNama[nm]) {
          existingRowIdx = i + 1;
          break;
        }
      }
      if (existingRowIdx === -1) {
        return { error: "Data pendaftaran atlet tidak ditemukan pada event " + targetEvent + "." };
      }

      var rowLama = data[existingRowIdx - 1];
      var existingEvent = String(rowLama[0] || "").replace(/^'/, "").trim();
      var existingNamaAtlet = String(rowLama[1] || "").replace(/^'/, "").trim();

      var biayaSatuan = (paket.biayaPerNomor !== undefined && paket.biayaPerNomor !== null && paket.biayaPerNomor !== "")
        ? parseInt(paket.biayaPerNomor, 10)
        : parseInt(String(rowLama[6] || "").replace(/[^0-9]/g, ""), 10);
      if (isNaN(biayaSatuan) || biayaSatuan < 0) {
        biayaSatuan = parseInt(String(rowLama[6] || "").replace(/[^0-9]/g, ""), 10) || 0;
      }

      var nomorStrFinal = inputNomorArr.join(", ");
      var hitungTotalNomor = inputNomorArr.length;
      var totalBiayaFinal = hitungTotalNomor * biayaSatuan;
      var statusBayarFinal = paket.statusBayar ? String(paket.statusBayar).trim() : (String(rowLama[8] || "").replace(/^'/, "").trim() || "Belum Lunas");
      var noHpFinal = (paket.noHpWali !== undefined && paket.noHpWali !== null)
        ? String(paket.noHpWali).trim()
        : String(rowLama[9] || "").replace(/^'/, "").trim();

      sheet.getRange(existingRowIdx, 5, 1, 6).setValues([[
        "'" + nomorStrFinal,
        hitungTotalNomor,
        biayaSatuan,
        totalBiayaFinal,
        "'" + statusBayarFinal,
        "'" + noHpFinal
      ]]);

      return {
        success: "Pendaftaran " + existingNamaAtlet + " berhasil diperbarui (" + hitungTotalNomor + " nomor).",
        eventNameSaved: existingEvent,
        biayaSaved: biayaSatuan,
        totalNomor: hitungTotalNomor,
        totalBiaya: totalBiayaFinal
      };
    } catch (err) {
      return { error: err.toString() };
    }
  });
}

function simpanPendaftaranLomba(token, paket) {
  var sesi;
  try {
    sesi = butuhPeran(token, ["pelatih"]);
  } catch (e) {
    return { error: e.message };
  }
  return denganLock(function() {
    try {
      var ss = SpreadsheetApp.getActiveSpreadsheet();
      var sheet = ss.getSheetByName("PENDAFTARAN_LOMBA");
      if (!sheet) {
        sheet = ss.insertSheet("PENDAFTARAN_LOMBA");
        sheet.appendRow(["NAMA_EVENT", "NAMA_ATLET", "TGL_LAHIR", "PA_PI", "NOMOR_DIIKUTI", "TOTAL_NOMOR", "BIAYA_PER_NOMOR", "TOTAL_BIAYA", "STATUS_BAYAR", "NO_HP_WALI", "TGL_INPUT"]);
      }

      var data = sheet.getDataRange().getDisplayValues();
      var targetEvent = String(paket.namaEvent).trim();
      var targetNamaKey = normalisasiNama(paket.namaLengkap || paket.namaAtlet);

      var inputNomorArr = Array.isArray(paket.nomorDiikuti) ? paket.nomorDiikuti : [paket.nomorDiikuti];

      var existingRowIdx = -1;
      var existingNomorArr = [];

      for (var i = 1; i < data.length; i++) {
        var ev = String(data[i][0] || "").trim();
        var nm = normalisasiNama(data[i][1]);

        if (ev.toLowerCase() === targetEvent.toLowerCase() && nm === targetNamaKey) {
          existingRowIdx = i + 1;
          var rawNomor = String(data[i][4] || "").trim();
          if (rawNomor) {
            existingNomorArr = rawNomor.split(",").map(function(s) { return s.trim(); });
          }
          break;
        }
      }

      var currentStatusBayar = paket.statusBayar;
      if (!currentStatusBayar) {
        if (existingRowIdx > 0 && data[existingRowIdx - 1][8]) {
          currentStatusBayar = data[existingRowIdx - 1][8];
        } else {
          currentStatusBayar = "Belum Lunas";
        }
      }

      var nomorDuplikat = [];
      var nomorBaruValid = [];

      inputNomorArr.forEach(function(nomor) {
        var clean = String(nomor).trim();
        if (clean !== "") {
          var isAlreadyRegistered = existingNomorArr.some(function(ex) {
            return ex.toLowerCase() === clean.toLowerCase();
          });

          if (isAlreadyRegistered) {
            nomorDuplikat.push(clean);
          } else {
            nomorBaruValid.push(clean);
          }
        }
      });

      if (nomorDuplikat.length > 0 && nomorBaruValid.length === 0 && !paket.isEditMode) {
        return {
          error: "Pendaftaran Ditolak! Atlet " + targetNamaKey + " sudah terdaftar di nomor: " + nomorDuplikat.join(", ") + " pada event " + targetEvent + "."
        };
      }

      var finalNomorSet = paket.isEditMode ? inputNomorArr : existingNomorArr.concat(nomorBaruValid);
      var nomorStrFinal = finalNomorSet.join(", ");
      var hitungTotalNomor = finalNomorSet.length;
      var biayaSatuan = parseInt(paket.biayaPerNomor) || 0;
      var totalBiayaFinal = hitungTotalNomor * biayaSatuan;

      var rowContent = [
        "'" + targetEvent,
        "'" + (paket.namaLengkap || paket.namaAtlet),
        "'" + paket.tglLahir,
        "'" + paket.paPi,
        "'" + nomorStrFinal,
        hitungTotalNomor,
        biayaSatuan,
        totalBiayaFinal,
        "'" + currentStatusBayar,
        "'" + (paket.noHpWali || ""),
        "'" + paket.tanggalInput
      ];

      if (existingRowIdx > 0) {
        sheet.getRange(existingRowIdx, 1, 1, rowContent.length).setValues([rowContent]);
      } else {
        sheet.appendRow(rowContent);
      }

      var waStatus = "Tidak dikirim (Checklist dimatikan)";
      var isKirimWa = (paket.kirimWaAuto === true || paket.kirimWa === true);

      if (isKirimWa && paket.noHpWali) {
        var resWa = kirimNotifikasiWaTagihanFonnte(token, {
          noHp: paket.noHpWali,
          namaAtlet: (paket.namaLengkap || paket.namaAtlet),
          namaEvent: targetEvent,
          nomorDiikuti: nomorStrFinal,
          totalBiaya: totalBiayaFinal,
          statusBayar: currentStatusBayar
        });
        waStatus = resWa.success ? resWa.success : resWa.error;
      }

      var msgSuccess = "Pendaftaran berhasil disimpan!";
      if (nomorDuplikat.length > 0 && !paket.isEditMode) {
        msgSuccess += " (Catatan: Nomor " + nomorDuplikat.join(", ") + " diabaikan karena sudah pernah terdaftar).";
      }

      return { success: msgSuccess, waStatus: waStatus, eventNameSaved: targetEvent, biayaSaved: biayaSatuan };
    } catch (err) {
      return { error: err.toString() };
    }
  });
}

function hapusPendaftaranAtlet(token, namaAtletKey, namaEvent) {
  var sesi;
  try {
    sesi = butuhPeran(token, ["pelatih"]);
  } catch (e) {
    return { error: e.message };
  }
  return denganLock(function() {
    try {
      var ss = SpreadsheetApp.getActiveSpreadsheet();
      var sheet = ss.getSheetByName("PENDAFTARAN_LOMBA");
      if (!sheet) return { error: "Sheet PENDAFTARAN_LOMBA tidak ditemukan." };

      var data = sheet.getDataRange().getValues();
      var targetEv = normalisasiNama(namaEvent);
      var targetAt = normalisasiNama(namaAtletKey);
      var deletedCount = 0;

      for (var i = data.length - 1; i >= 1; i--) {
        var ev = normalisasiNama(data[i][0]);
        var at = normalisasiNama(data[i][1]);

        // Pencocokan PERSIS (setelah normalisasi) — tanpa substring.
        var isEvMatch = (targetEv === "" || targetEv === "ALL" || ev === targetEv);
        var isAtMatch = (at === targetAt);

        if (isEvMatch && isAtMatch) {
          sheet.deleteRow(i + 1);
          deletedCount++;
        }
      }

      if (deletedCount > 0) {
        return { success: "Pendaftaran atlet " + namaAtletKey + " berhasil dihapus dari lomba." };
      } else {
        return { error: "Data pendaftaran atlet tidak ditemukan di spreadsheet." };
      }
    } catch (err) {
      return { error: err.toString() };
    }
  });
}

function getRekapPendaftaranLomba(token, filterEvent) {
  var sesi;
  try {
    sesi = butuhPeran(token, ["pelatih", "wali"]);
  } catch (e) {
    return { error: e.message };
  }
  try {
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var sheetPendaftaran = ss.getSheetByName("PENDAFTARAN_LOMBA");
    var sheetProfil = ss.getSheetByName("PROFIL_ATLET") || ss.getSheetByName("PROFIL");

    if (!sheetPendaftaran) return [];

    var mapNamaLengkap = {};
    var namaLengkapAnakWali = "";
    if (sheetProfil) {
      var pData = sheetProfil.getDataRange().getDisplayValues();
      if (pData.length > 1) {
        var hP = pData[0];
        var idxP = getColumnIndex(hP, ["NAMA_PANGGILAN", "PANGGILAN", "KEY"]);
        var idxL = getColumnIndex(hP, ["NAMA_LENGKAP", "NAMA LENGKAP", "NAMA"]);
        if (idxP === -1) idxP = 0; if (idxL === -1) idxL = 1;

        for (var p = 1; p < pData.length; p++) {
          var pKey = String(pData[p][idxP] || "").toUpperCase().trim();
          var pLkp = String(pData[p][idxL] || "").trim();
          if (pKey) mapNamaLengkap[pKey] = pLkp || pKey;
          if (sesi.role === "wali" && normalisasiNama(pData[p][idxP]) === normalisasiNama(sesi.atletKey)) {
            namaLengkapAnakWali = pLkp;
          }
        }
      }
    }

    var data = sheetPendaftaran.getDataRange().getDisplayValues();
    if (data.length < 2) return [];

    var consolidatedMap = {};

    for (var i = 1; i < data.length; i++) {
      var namaEvent = String(data[i][0] || "").trim();

      if (filterEvent && filterEvent !== "all" && namaEvent.toLowerCase() !== String(filterEvent).trim().toLowerCase()) {
        continue;
      }

      var rawNama = String(data[i][1] || "").trim();
      var rawNamaKey = rawNama.toUpperCase();
      var namaTampil = mapNamaLengkap[rawNamaKey] ? mapNamaLengkap[rawNamaKey] : rawNama;

      // Wali hanya melihat baris anaknya sendiri.
      if (sesi.role === "wali") {
        var cocokAnak = (normalisasiNama(rawNama) === normalisasiNama(sesi.atletKey)) ||
          (normalisasiNama(namaTampil) === normalisasiNama(sesi.atletKey)) ||
          (namaLengkapAnakWali && normalisasiNama(rawNama) === normalisasiNama(namaLengkapAnakWali));
        if (!cocokAnak) continue;
      }

      var comboKey = namaEvent.toUpperCase() + "_" + namaTampil.toUpperCase();
      var rawNomorStr = String(data[i][4] || "").trim();
      var arrNomor = rawNomorStr ? rawNomorStr.split(",").map(function(s){ return s.trim(); }) : [];

      if (!consolidatedMap[comboKey]) {
        consolidatedMap[comboKey] = {
          namaEvent: namaEvent,
          namaAtlet: namaTampil,
          tglLahir: data[i][2] || "-",
          paPi: data[i][3] || "-",
          nomorSet: arrNomor,
          biayaPerNomor: parseInt(data[i][6]) || 50000,
          statusBayar: data[i][8] || "Belum Lunas",
          noHpWali: data[i][9] || "-",
          tanggalInput: data[i][10] || "-"
        };
      } else {
        arrNomor.forEach(function(nomor) {
          if (nomor && consolidatedMap[comboKey].nomorSet.indexOf(nomor) === -1) {
            consolidatedMap[comboKey].nomorSet.push(nomor);
          }
        });
      }
    }

    var result = [];
    Object.keys(consolidatedMap).forEach(function(key) {
      var item = consolidatedMap[key];
      var totalNomor = item.nomorSet.length;
      var totalBiaya = totalNomor * item.biayaPerNomor;

      result.push({
        namaEvent: item.namaEvent,
        namaAtlet: item.namaAtlet,
        tglLahir: item.tglLahir,
        paPi: item.paPi,
        nomorDiikuti: item.nomorSet.join(", "),
        totalNomor: totalNomor,
        biayaPerNomor: item.biayaPerNomor,
        totalBiaya: totalBiaya,
        statusBayar: item.statusBayar,
        noHpWali: item.noHpWali,
        tanggalInput: item.tanggalInput
      });
    });

    return result;
  } catch (err) {
    return { error: err.toString() };
  }
}

function updateInformasiEventA3(token, oldName, newName, newBiaya) {
  var sesi;
  try {
    sesi = butuhPeran(token, ["pelatih"]);
  } catch (e) {
    return { error: e.message };
  }
  return denganLock(function() {
    try {
      var ss = SpreadsheetApp.getActiveSpreadsheet();
      var sheet = ss.getSheetByName("PENDAFTARAN_LOMBA");
      if (!sheet) return { error: "Sheet PENDAFTARAN_LOMBA tidak ditemukan!" };

      var data = sheet.getDataRange().getDisplayValues();
      var targetOld = String(oldName).trim().toLowerCase();

      for (var i = 1; i < data.length; i++) {
        var ev = String(data[i][0] || "").trim().toLowerCase();
        if (ev === targetOld) {
          sheet.getRange(i + 1, 1).setValue("'" + newName);
          if (newBiaya && newBiaya > 0) {
            var totalNomor = parseInt(data[i][5]) || 0;
            var newTotalBiaya = totalNomor * newBiaya;
            sheet.getRange(i + 1, 7).setValue(newBiaya);
            sheet.getRange(i + 1, 8).setValue(newTotalBiaya);
          }
        }
      }
      return { success: "Informasi Event berhasil diperbarui!" };
    } catch (err) {
      return { error: err.toString() };
    }
  });
}

// ALIAS FUNGSI UNTUK PEMANGGILAN DARI INDEX.HTML
function editEventA3Header(token, oldName, newName, newBiaya) {
  return updateInformasiEventA3(token, oldName, newName, newBiaya);
}

// EDIT EVENT LOMBA (v13.8.6) — semua field yang bisa diisi saat buat event
// (nama, tanggal, lokasi, kategori, biaya) bisa diubah. Baris EVENT_LOMBA
// yang sama diperbarui (tidak dibuat baris baru); bila nama diganti, nama di
// PENDAFTARAN_LOMBA ikut diganti, dan bila biaya diganti, biaya per nomor +
// total biaya pendaftaran yang sudah ada ikut dihitung ulang. Bila event
// lama hanya ada di PENDAFTARAN_LOMBA (tanpa baris metadata), baris metadata
// baru dibuatkan di EVENT_LOMBA.
function editEventLomba(token, oldName, paket) {
  var sesi;
  try {
    sesi = butuhPeran(token, ["pelatih"]);
  } catch (e) {
    return { error: e.message };
  }
  return denganLock(function() {
    try {
      var ss = SpreadsheetApp.getActiveSpreadsheet();
      var namaLama = String(oldName || "").trim();
      if (!namaLama) return { error: "Event yang akan diubah tidak ditemukan." };
      var oldKey = namaLama.toLowerCase();
      var namaBaru = String((paket && paket.namaEvent) || "").trim();
      if (!namaBaru) return { error: "Nama event wajib diisi." };
      var biayaRaw = paket ? paket.biayaPerNomor : undefined;
      var biaya = (biayaRaw === undefined || biayaRaw === "" || biayaRaw === null) ? NaN : parseInt(biayaRaw, 10);
      if (!isNaN(biaya) && biaya < 0) return { error: "Biaya per nomor tidak boleh negatif." };
      var kategori = paket ? String(paket.kategori || "").trim() : "";
      if (kategori && ["Resmi", "Fun", "Krapsi", "Kras"].indexOf(kategori) === -1) {
        return { error: "Kategori tidak dikenal: " + kategori };
      }
      var tanggal = paket ? String(paket.tanggal || "").trim() : "";
      var lokasi = paket ? String(paket.lokasi || "").trim() : "";
      var gantiNama = namaBaru.toLowerCase() !== oldKey;

      var sheetEv = ss.getSheetByName("EVENT_LOMBA");
      var sheetP = ss.getSheetByName("PENDAFTARAN_LOMBA");

      // Cek duplikat bila nama diganti (di kedua sheet, seperti tambahEventLomba).
      if (gantiNama) {
        if (sheetEv) {
          var dataEvCek = sheetEv.getDataRange().getDisplayValues();
          for (var c = 1; c < dataEvCek.length; c++) {
            if (String(dataEvCek[c][0] || "").trim().toLowerCase() === namaBaru.toLowerCase()) {
              return { error: "Event \"" + namaBaru + "\" sudah ada." };
            }
          }
        }
        if (sheetP) {
          var dataPCek = sheetP.getDataRange().getDisplayValues();
          for (var d = 1; d < dataPCek.length; d++) {
            if (String(dataPCek[d][0] || "").trim().toLowerCase() === namaBaru.toLowerCase()) {
              return { error: "Event \"" + namaBaru + "\" sudah ada (di pendaftaran lama)." };
            }
          }
        }
      }

      // 1) Perbarui baris metadata di EVENT_LOMBA (tanggal kosong = pertahankan lama).
      var ketemuEv = false;
      if (sheetEv) {
        var dataEv = sheetEv.getDataRange().getDisplayValues();
        if (dataEv.length > 1) {
          var hEv = dataEv[0];
          var idxNama = getColumnIndex(hEv, ["NAMA_EVENT"]); if (idxNama === -1) idxNama = 0;
          var idxTgl = getColumnIndex(hEv, ["TANGGAL"]); if (idxTgl === -1) idxTgl = 1;
          var idxLok = getColumnIndex(hEv, ["LOKASI"]); if (idxLok === -1) idxLok = 2;
          var idxKat = getColumnIndex(hEv, ["KATEGORI"]); if (idxKat === -1) idxKat = 3;
          var idxBiaya = getColumnIndex(hEv, ["BIAYA_PER_NOMOR"]); if (idxBiaya === -1) idxBiaya = 4;
          for (var i = 1; i < dataEv.length; i++) {
            if (String(dataEv[i][idxNama] || "").trim().toLowerCase() === oldKey) {
              sheetEv.getRange(i + 1, idxNama + 1).setValue("'" + namaBaru);
              if (tanggal) sheetEv.getRange(i + 1, idxTgl + 1).setValue("'" + tanggal);
              sheetEv.getRange(i + 1, idxLok + 1).setValue(lokasi ? "'" + lokasi : "");
              if (kategori) sheetEv.getRange(i + 1, idxKat + 1).setValue("'" + kategori);
              if (!isNaN(biaya)) sheetEv.getRange(i + 1, idxBiaya + 1).setValue(biaya);
              ketemuEv = true;
              break;
            }
          }
        }
      }

      // 2) Ganti nama + hitung ulang biaya di PENDAFTARAN_LOMBA.
      var jmlPendaftar = 0;
      if (sheetP) {
        var dataP = sheetP.getDataRange().getDisplayValues();
        for (var j = 1; j < dataP.length; j++) {
          if (String(dataP[j][0] || "").trim().toLowerCase() === oldKey) {
            jmlPendaftar++;
            if (gantiNama) sheetP.getRange(j + 1, 1).setValue("'" + namaBaru);
            if (!isNaN(biaya)) {
              var totalNomor = parseInt(dataP[j][5]) || 0;
              sheetP.getRange(j + 1, 7).setValue(biaya);
              sheetP.getRange(j + 1, 8).setValue(totalNomor * biaya);
            }
          }
        }
      }

      if (!ketemuEv && jmlPendaftar === 0) {
        return { error: "Event \"" + namaLama + "\" tidak ditemukan." };
      }
      if (!ketemuEv && sheetEv) {
        // Event lama hanya ada di pendaftaran: buatkan baris metadata baru.
        sheetEv.appendRow([namaBaru, tanggal, lokasi, kategori || "Resmi", isNaN(biaya) ? 50000 : biaya, sesi.username || sesi.atletKey || "pelatih", new Date()]);
      }
      return { success: "Event \"" + namaBaru + "\" berhasil diperbarui." };
    } catch (err) {
      return { error: err.toString() };
    }
  });
}

function hapusEventA3(token, eventName) {
  var sesi;
  try {
    sesi = butuhPeran(token, ["pelatih"]);
  } catch (e) {
    return { error: e.message };
  }
  return denganLock(function() {
    try {
      var ss = SpreadsheetApp.getActiveSpreadsheet();
      var sheet = ss.getSheetByName("PENDAFTARAN_LOMBA");
      if (!sheet) return { error: "Sheet PENDAFTARAN_LOMBA tidak ditemukan!" };

      var data = sheet.getDataRange().getDisplayValues();
      var targetEv = String(eventName).trim().toLowerCase();
      var jmlBaris = 0;
      var atletSet = {};
      for (var i = data.length - 1; i >= 1; i--) {
        var ev = String(data[i][0] || "").trim().toLowerCase();
        if (ev === targetEv) {
          jmlBaris++;
          var nmAtlet = String(data[i][1] || "").trim().toUpperCase();
          if (nmAtlet) atletSet[nmAtlet] = true;
          sheet.deleteRow(i + 1);
        }
      }
      // Bersihkan juga metadata event (sheet EVENT_LOMBA) bila ada.
      var sheetEv = ss.getSheetByName("EVENT_LOMBA");
      if (sheetEv) {
        var dataEv = sheetEv.getDataRange().getDisplayValues();
        for (var k = dataEv.length - 1; k >= 1; k--) {
          if (String(dataEv[k][0] || "").trim().toLowerCase() === targetEv) sheetEv.deleteRow(k + 1);
        }
      }
      var jmlAtlet = Object.keys(atletSet).length;
      var infoHapus = jmlBaris > 0
        ? (" beserta " + jmlBaris + " pendaftaran (" + jmlAtlet + " atlet)")
        : " (belum ada pendaftaran)";
      return { success: "Event " + eventName + infoHapus + " berhasil dihapus!" };
    } catch (err) {
      return { error: err.toString() };
    }
  });
}

// ====================================================
// MODUL PRESENSI LATIHAN (sheet PRESENSI_LATIHAN)
// Kolom: TIMESTAMP, TANGGAL, NAMA_ATLET, STATUS, CATATAN
// ====================================================

function getPresensiSheet() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheet = ss.getSheetByName("PRESENSI_LATIHAN");
  if (!sheet) {
    sheet = ss.insertSheet("PRESENSI_LATIHAN");
    sheet.appendRow(["TIMESTAMP", "TANGGAL", "NAMA_ATLET", "STATUS", "CATATAN"]);
  }
  return sheet;
}

function simpanPresensiSatuAtlet(token, namaAtlet, status, catatan) {
  var sesi;
  try {
    sesi = butuhPeran(token, ["pelatih"]);
  } catch (e) {
    return { error: e.message };
  }
  return denganLock(function() {
    try {
      var sheet = getPresensiSheet();
      var hariIni = formatTanggalStr(new Date());
      var kunciNama = normalisasiNama(namaAtlet);
      if (!kunciNama) return { error: "Nama atlet wajib diisi." };
      var st = String(status || "Hadir").trim();

      var data = sheet.getDataRange().getDisplayValues();
      if (data.length > 1) {
        var headers = data[0];
        var idxTgl = getColumnIndex(headers, ["TANGGAL"]);
        var idxNama = getColumnIndex(headers, ["NAMA_ATLET", "NAMA"]);
        if (idxTgl === -1) idxTgl = 1;
        if (idxNama === -1) idxNama = 2;
        for (var i = 1; i < data.length; i++) {
          if (normalisasiNama(data[i][idxNama]) === kunciNama && formatTanggalStr(data[i][idxTgl]) === hariIni) {
            return { error: "Atlet sudah presensi hari ini." };
          }
        }
      }

      sheet.appendRow([new Date(), hariIni, "'" + String(namaAtlet).toUpperCase(), "'" + st, "'" + (catatan || "")]);
      return { success: "Presensi " + String(namaAtlet).toUpperCase() + " (" + st + ") berhasil disimpan!" };
    } catch (err) {
      return { error: err.toString() };
    }
  });
}

function hapusPresensi(token, rowIndex) {
  var sesi;
  try {
    sesi = butuhPeran(token, ["pelatih"]);
  } catch (e) {
    return { error: e.message };
  }
  return denganLock(function() {
    try {
      var sheet = getPresensiSheet();
      var baris = Number(rowIndex);
      if (!(baris > 1) || baris % 1 !== 0 || baris > sheet.getLastRow()) {
        return { error: "Baris presensi tidak valid." };
      }
      sheet.deleteRow(baris);
      return { success: "Presensi berhasil dihapus." };
    } catch (err) {
      return { error: err.toString() };
    }
  });
}

function getStatistikPresensiAtlet(token, namaPanggilan) {
  var sesi;
  try {
    sesi = butuhPeran(token, ["pelatih", "wali"]);
  } catch (e) {
    return { error: e.message };
  }
  try {
    // Cari nama lengkap atlet untuk pencocokan persis dua arah.
    var namaLengkap = "";
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var sheetProfil = ss.getSheetByName("PROFIL_ATLET") || ss.getSheetByName("PROFIL");
    if (sheetProfil) {
      var pData = sheetProfil.getDataRange().getDisplayValues();
      for (var p = 1; p < pData.length; p++) {
        if (normalisasiNama(pData[p][0]) === normalisasiNama(namaPanggilan)) { namaLengkap = String(pData[p][1] || ""); break; }
        if (normalisasiNama(pData[p][1]) === normalisasiNama(namaPanggilan)) { namaLengkap = String(pData[p][1] || ""); break; }
      }
    }
    if (!bolehAksesAtlet(sesi, namaPanggilan, namaLengkap)) return { error: "AKSES_DITOLAK" };
    var hasil = hitungPresensiAtlet(namaPanggilan, namaLengkap);
    return {
      namaAtlet: String(namaPanggilan || "").toUpperCase(),
      totalSesi: hasil.totalSesi,
      hadir: hasil.hadir,
      izin: hasil.izin,
      alpha: hasil.alpha,
      persen: hasil.persen,
      riwayat: hasil.riwayat10,
      riwayat10: hasil.riwayat10
    };
  } catch (err) {
    return { error: err.toString() };
  }
}

function getRekapPresensiAnalisis(token, bulan) {
  var sesi;
  try {
    sesi = butuhPeran(token, ["pelatih"]);
  } catch (e) {
    return { error: e.message };
  }
  try {
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var sheet = ss.getSheetByName("PRESENSI_LATIHAN");
    var target = parseBulanTahun(bulan);
    // Bila parameter bulan tidak bisa diparse, pakai bulan berjalan.
    var bulanTarget = target ? target.bulanIndex : new Date().getMonth();
    var tahunTarget = target && target.tahun ? target.tahun : new Date().getFullYear();

    // Mulai dari daftar PROFIL_ATLET agar atlet tanpa sesi pun
    // tampil dengan persen 0 (Perlu Perhatian).
    var agregasi = {};
    var urutan = [];
    var sheetProfil = ss.getSheetByName("PROFIL_ATLET") || ss.getSheetByName("PROFIL");
    if (sheetProfil) {
      var pData = sheetProfil.getDataRange().getDisplayValues();
      var idxStatusP = getColumnIndex(pData[0], ["STATUS", "STATUS_PERSETUJUAN"]);
      for (var p = 1; p < pData.length; p++) {
        var nm = String(pData[p][0] || "").trim().toUpperCase();
        if (!nm) continue;
        if (idxStatusP !== -1 && String(pData[p][idxStatusP] || "").trim().toUpperCase() === "MENUNGGU") continue;
        var kunci = normalisasiNama(nm);
        if (!agregasi[kunci]) {
          agregasi[kunci] = { namaAtlet: nm, totalSesi: 0, hadir: 0, izin: 0, alpha: 0, persen: 0, kategori: "Perlu Perhatian" };
          urutan.push(kunci);
        }
      }
    }

    if (sheet) {
      var data = sheet.getDataRange().getDisplayValues();
      if (data.length > 1) {
        var headers = data[0];
        var idxTgl = getColumnIndex(headers, ["TANGGAL"]);
        var idxNama = getColumnIndex(headers, ["NAMA_ATLET", "NAMA"]);
        var idxStatus = getColumnIndex(headers, ["STATUS"]);
        if (idxTgl === -1) idxTgl = 1;
        if (idxNama === -1) idxNama = 2;
        if (idxStatus === -1) idxStatus = 3;
        for (var i = 1; i < data.length; i++) {
          var tglVal = data[i][idxTgl];
          var d = (tglVal instanceof Date) ? tglVal : new Date(String(tglVal || ""));
          // Fallback: parse dd/MM/yyyy secara manual bila Date gagal.
          if (isNaN(d.getTime()) && /^\d{2}\/\d{2}\/\d{4}$/.test(String(tglVal || "").trim())) {
            var pp = String(tglVal).split("/");
            d = new Date(parseInt(pp[2], 10), parseInt(pp[1], 10) - 1, parseInt(pp[0], 10));
          }
          if (isNaN(d.getTime())) continue;
          if (d.getMonth() !== bulanTarget || d.getFullYear() !== tahunTarget) continue;
          var kunciNama = normalisasiNama(data[i][idxNama]);
          if (!kunciNama) continue;
          if (!agregasi[kunciNama]) {
            agregasi[kunciNama] = { namaAtlet: String(data[i][idxNama] || "").trim().toUpperCase(), totalSesi: 0, hadir: 0, izin: 0, alpha: 0, persen: 0, kategori: "Perlu Perhatian" };
            urutan.push(kunciNama);
          }
          var st = String(data[i][idxStatus] || "").trim().toLowerCase();
          agregasi[kunciNama].totalSesi++;
          if (st === "hadir") agregasi[kunciNama].hadir++;
          else if (st === "izin") agregasi[kunciNama].izin++;
          else if (st === "alpha") agregasi[kunciNama].alpha++;
        }
      }
    }

    var hasil = [];
    for (var u = 0; u < urutan.length; u++) {
      var item = agregasi[urutan[u]];
      item.persen = item.totalSesi > 0 ? Math.round(item.hadir / item.totalSesi * 100) : 0;
      if (item.persen >= 70) item.kategori = "Sangat Disiplin";
      else if (item.persen >= 50) item.kategori = "Cukup Aktif";
      else item.kategori = "Perlu Perhatian";
      hasil.push(item);
    }
    hasil.sort(function(a, b) { return b.persen - a.persen; });
    return hasil;
  } catch (err) {
    return { error: err.toString() };
  }
}

function kirimIzinLatihanWali(token, paket) {
  var sesi;
  try {
    sesi = butuhPeran(token, ["wali"]);
  } catch (e) {
    return { error: e.message };
  }
  if (!paket || !paket.namaAtlet) return { error: "Nama atlet wajib diisi." };
  if (!bolehAksesAtlet(sesi, paket.namaAtlet, "")) return { error: "AKSES_DITOLAK" };
  return denganLock(function() {
    try {
      var sheet = getPresensiSheet();
      var tanggalStr = tanggalYmdKeDmy(paket.tanggal || new Date());
      var alasan = String(paket.alasan || "").trim();
      sheet.appendRow([new Date(), tanggalStr, "'" + String(paket.namaAtlet).toUpperCase(), "'Izin", "'Izin Wali: " + alasan]);
      return { success: "Surat izin latihan berhasil dikirim!" };
    } catch (err) {
      return { error: err.toString() };
    }
  });
}

function getHistoryPresensiSpesifikAtlet(token, namaPanggilan) {
  var sesi;
  try {
    sesi = butuhPeran(token, ["pelatih", "wali"]);
  } catch (e) {
    return { error: e.message };
  }
  try {
    var namaLengkap = "";
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var sheetProfil = ss.getSheetByName("PROFIL_ATLET") || ss.getSheetByName("PROFIL");
    if (sheetProfil) {
      var pData = sheetProfil.getDataRange().getDisplayValues();
      for (var p = 1; p < pData.length; p++) {
        if (normalisasiNama(pData[p][0]) === normalisasiNama(namaPanggilan)) { namaLengkap = String(pData[p][1] || ""); break; }
        if (normalisasiNama(pData[p][1]) === normalisasiNama(namaPanggilan)) { namaLengkap = String(pData[p][1] || ""); break; }
      }
    }
    if (!bolehAksesAtlet(sesi, namaPanggilan, namaLengkap)) return { error: "AKSES_DITOLAK" };
    var hasil = hitungPresensiAtlet(namaPanggilan, namaLengkap);
    return {
      namaAtlet: String(namaPanggilan || "").toUpperCase(),
      hadir: hasil.hadir,
      izin: hasil.izin,
      alpha: hasil.alpha,
      total: hasil.totalSesi,
      totalSesi: hasil.totalSesi,
      persen: hasil.persen,
      riwayat: hasil.riwayat10,
      riwayat10: hasil.riwayat10
    };
  } catch (err) {
    return { error: err.toString() };
  }
}

function getDaftarIzinLatihan(token) {
  var sesi;
  try {
    sesi = butuhPeran(token, ["pelatih"]);
  } catch (e) {
    return { error: e.message };
  }
  try {
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var sheet = ss.getSheetByName("PRESENSI_LATIHAN");
    if (!sheet) return [];
    var data = sheet.getDataRange().getDisplayValues();
    if (data.length < 2) return [];
    var headers = data[0];
    var idxTgl = getColumnIndex(headers, ["TANGGAL"]);
    var idxNama = getColumnIndex(headers, ["NAMA_ATLET", "NAMA"]);
    var idxStatus = getColumnIndex(headers, ["STATUS"]);
    var idxCatatan = getColumnIndex(headers, ["CATATAN"]);
    if (idxTgl === -1) idxTgl = 1;
    if (idxNama === -1) idxNama = 2;
    if (idxStatus === -1) idxStatus = 3;
    if (idxCatatan === -1) idxCatatan = 4;
    var hasil = [];
    for (var i = 1; i < data.length; i++) {
      if (String(data[i][idxStatus] || "").trim().toLowerCase() !== "izin") continue;
      hasil.push({
        rowIndex: i + 1,
        tanggal: formatTanggalStr(data[i][idxTgl]),
        namaAtlet: String(data[i][idxNama] || ""),
        status: String(data[i][idxStatus] || ""),
        catatan: String(data[i][idxCatatan] || "")
      });
    }
    hasil.reverse();
    return hasil;
  } catch (err) {
    return { error: err.toString() };
  }
}

// ====================================================
// MODUL SPP / IURAN (sheet PEMBAYARAN_SPP)
// Kolom: TIMESTAMP, NAMA PANGGILAN, NAMA LENGKAP,
//        BULAN TAHUN, NOMINAL, STATUS, CATATAN, FOTO BUKTI
// ====================================================

function getSppSheet() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheet = ss.getSheetByName("PEMBAYARAN_SPP");
  if (!sheet) {
    sheet = ss.insertSheet("PEMBAYARAN_SPP");
    sheet.appendRow(["TIMESTAMP", "NAMA PANGGILAN", "NAMA LENGKAP", "BULAN TAHUN", "NOMINAL", "STATUS", "CATATAN", "FOTO BUKTI"]);
  }
  return sheet;
}

function submitKonfirmasiSppWali(token, paket) {
  var sesi;
  try {
    sesi = butuhPeran(token, ["wali"]);
  } catch (e) {
    return { error: e.message };
  }
  if (!paket || !paket.namaPanggilan) return { error: "Nama panggilan wajib diisi." };
  if (!bolehAksesAtlet(sesi, paket.namaPanggilan, paket.namaLengkap)) return { error: "AKSES_DITOLAK" };
  // v13.8.3 - foto bukti transfer WAJIB (wali tidak bisa konfirmasi tanpa bukti).
  if (!paket.fotoBukti || String(paket.fotoBukti).length < 1000) return { error: "Foto bukti transfer wajib diunggah." };
  return denganLock(function() {
    try {
      var sheet = getSppSheet();
      // Anti-duplikat: bila sudah ada baris dengan nama panggilan,
      // bulan, dan nominal yang sama berstatus PENDING VERIFIKASI,
      // jangan tambah baris baru (tombol Kirim ditekan dua kali
      // atau retry setelah timeout).
      var dataLama = sheet.getDataRange().getDisplayValues();
      if (dataLama.length > 1) {
        var headersLama = dataLama[0];
        var idxPanggilan = getColumnIndex(headersLama, ["NAMA PANGGILAN", "NAMA_PANGGILAN"]);
        var idxBulan = getColumnIndex(headersLama, ["BULAN TAHUN", "BULAN_TAHUN", "BULAN"]);
        var idxNominal = getColumnIndex(headersLama, ["NOMINAL"]);
        var idxStatus = getColumnIndex(headersLama, ["STATUS"]);
        var idxFotoLama = getColumnIndex(headersLama, ["FOTO BUKTI", "FOTO_BUKTI"]);
        if (idxPanggilan === -1) idxPanggilan = 1;
        if (idxBulan === -1) idxBulan = 3;
        if (idxNominal === -1) idxNominal = 4;
        if (idxStatus === -1) idxStatus = 5;
        var kunciNama = normalisasiNama(paket.namaPanggilan);
        var bulanFmt = formatBulanTahunIndonesia(paket.bulanTahun);
        var nomBaruStr = String(paket.nominal || "").trim();
        var nomBaruNum = Number(paket.nominal);
        for (var i = 1; i < dataLama.length; i++) {
          var samaNama = normalisasiNama(dataLama[i][idxPanggilan]) === kunciNama;
          var samaBulan = normalisasiNama(formatBulanTahunIndonesia(dataLama[i][idxBulan])) === normalisasiNama(bulanFmt);
          var samaNominal = String(dataLama[i][idxNominal] || "").trim() === nomBaruStr ||
            (!isNaN(nomBaruNum) && nomBaruStr !== "" && Number(dataLama[i][idxNominal]) === nomBaruNum);
          var masihPending = normalisasiNama(dataLama[i][idxStatus]) === "PENDING VERIFIKASI";
          if (samaNama && samaBulan && samaNominal && masihPending) {
            // v13.8.3 - baris lama tanpa bukti: tempelkan bukti dari kiriman baru.
            if (!String(dataLama[i][idxFotoLama] || "").trim() && paket.fotoBukti) {
              sheet.getRange(i + 1, idxFotoLama + 1).setValue(paket.fotoBukti);
              return { success: "Bukti transfer berhasil ditambahkan ke konfirmasi sebelumnya (PENDING VERIFIKASI)." };
            }
            return { success: "Konfirmasi SPP sudah terkirim sebelumnya (PENDING VERIFIKASI)." };
          }
        }
      }
      sheet.appendRow([
        new Date(),
        "'" + String(paket.namaPanggilan || "").toUpperCase(),
        "'" + String(paket.namaLengkap || ""),
        "'" + formatBulanTahunIndonesia(paket.bulanTahun),
        paket.nominal,
        "'PENDING VERIFIKASI",
        "'" + (paket.catatan || ""),
        paket.fotoBukti || ""
      ]);
      return { success: "Konfirmasi SPP berhasil dikirim, menunggu verifikasi pelatih." };
    } catch (err) {
      return { error: err.toString() };
    }
  });
}

function prosesVerifikasiSppCoach(token, rowIndex, statusBaru) {
  var sesi;
  try {
    sesi = butuhPeran(token, ["pelatih"]);
  } catch (e) {
    return { error: e.message };
  }
  return denganLock(function() {
    try {
      var sheet = getSppSheet();
      if (!rowIndex || rowIndex <= 1) return { error: "Baris data tidak valid!" };
      if (rowIndex > sheet.getLastRow()) return { error: "Baris data tidak ditemukan!" };
      var data = sheet.getDataRange().getDisplayValues();
      var headers = data[0];
      var idxStatus = getColumnIndex(headers, ["STATUS"]);
      if (idxStatus === -1) idxStatus = 5;
      sheet.getRange(rowIndex, idxStatus + 1).setValue("'" + String(statusBaru || "").trim());
      return { success: "Status SPP berhasil diubah menjadi " + String(statusBaru || "").trim() + "." };
    } catch (err) {
      return { error: err.toString() };
    }
  });
}

function hapusSpp(token, rowIndex) {
  var sesi;
  try {
    sesi = butuhPeran(token, ["pelatih"]);
  } catch (e) {
    return { error: e.message };
  }
  return denganLock(function() {
    try {
      var sheet = getSppSheet();
      var baris = Number(rowIndex);
      if (!(baris > 1) || baris % 1 !== 0 || baris > sheet.getLastRow()) {
        return { error: "Baris SPP tidak valid." };
      }
      sheet.deleteRow(baris);
      return { success: "Konfirmasi SPP berhasil dihapus." };
    } catch (err) {
      return { error: err.toString() };
    }
  });
}

// ====================================================
// KONFIRMASI PEMBAYARAN LOMBA (v13.8.7, riwayat v13.8.8) — cermin pola SPP.
// Status: "Belum Lunas" -> "Menunggu Konfirmasi" -> "Lunas"
// (ditolak pelatih kembali "Belum Lunas", wali bisa kirim ulang).
// STATUS_BAYAR di PENDAFTARAN_LOMBA = sumber kebenaran status.
// ====================================================
function getKonfirmasiBayarLombaSheet_() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheet = ss.getSheetByName("KONFIRMASI_BAYAR_LOMBA");
  if (!sheet) {
    sheet = ss.insertSheet("KONFIRMASI_BAYAR_LOMBA");
    sheet.appendRow(["TIMESTAMP", "NAMA_EVENT", "NAMA_ATLET", "NOMINAL", "FOTO_BUKTI", "STATUS_KONFIRMASI", "DIPROSES_OLEH", "WAKTU_PROSES", "USERNAME_WALI"]);
  }
  return sheet;
}

// Internal: baris PENDAFTARAN_LOMBA milik anak wali ini untuk satu event
// (pencocokan sama seperti getPendaftaranLombaWali).
function cariBarisPendaftaranWali_(sesi, namaEvent) {
  var profil = cariProfilAtletByKey_(sesi.atletKey);
  var kunciSesi = normalisasiNama(sesi.atletKey);
  var kunciPanggilan = profil ? normalisasiNama(profil.panggilan) : "";
  var kunciLengkap = profil ? normalisasiNama(profil.lengkap) : "";
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheet = ss.getSheetByName("PENDAFTARAN_LOMBA");
  if (!sheet) return null;
  var data = sheet.getDataRange().getDisplayValues();
  var evNorm = String(namaEvent || "").trim().toLowerCase();
  var hasil = { sheet: sheet, baris: [], namaAtlet: "", totalBiaya: 0, statusBayar: "" };
  for (var i = 1; i < data.length; i++) {
    var ev = String(data[i][0] || "").replace(/^'/, "").trim();
    if (!ev || ev.toLowerCase() !== evNorm) continue;
    var rawNama = String(data[i][1] || "").replace(/^'/, "").trim();
    var rawNorm = normalisasiNama(rawNama);
    var cocok = (rawNorm === kunciSesi) ||
      (kunciPanggilan && rawNorm === kunciPanggilan) ||
      (kunciLengkap && rawNorm === kunciLengkap);
    if (!cocok) continue;
    hasil.baris.push(i + 1);
    if (!hasil.namaAtlet) hasil.namaAtlet = rawNama;
    hasil.totalBiaya += parseInt(String(data[i][7] || "").replace(/[^0-9]/g, ""), 10) || 0;
    if (!hasil.statusBayar) hasil.statusBayar = String(data[i][8] || "").replace(/^'/, "").trim();
  }
  return hasil.baris.length ? hasil : null;
}

function submitKonfirmasiBayarLombaWali(token, paket) {
  var sesi;
  try {
    sesi = butuhPeran(token, ["wali"]);
  } catch (e) {
    return { error: e.message };
  }
  if (!paket || !paket.namaEvent) return { error: "Event wajib diisi." };
  var nominal = Number(paket.nominal);
  if (!(nominal > 0)) return { error: "Nominal wajib diisi lebih dari 0." };
  // Foto bukti transfer WAJIB, sama seperti SPP.
  if (!paket.fotoBukti || String(paket.fotoBukti).length < 1000) return { error: "Foto bukti transfer wajib diunggah." };
  return denganLock(function() {
    try {
      var info = cariBarisPendaftaranWali_(sesi, paket.namaEvent);
      if (!info) return { error: "Pendaftaran lomba untuk event ini tidak ditemukan." };
      if (info.statusBayar === "Lunas") return { success: "Pembayaran lomba ini sudah Lunas." };
      var sheet = getKonfirmasiBayarLombaSheet_();
      // Idempoten: sudah ada konfirmasi Menunggu untuk atlet+event ini,
      // jangan buat duplikat aktif.
      var data = sheet.getDataRange().getDisplayValues();
      for (var i = 1; i < data.length; i++) {
        var samaEvent = String(data[i][1] || "").replace(/^'/, "").trim().toLowerCase() === String(paket.namaEvent).trim().toLowerCase();
        var samaAtlet = normalisasiNama(String(data[i][2] || "").replace(/^'/, "")) === normalisasiNama(info.namaAtlet);
        var masihMenunggu = String(data[i][5] || "").replace(/^'/, "").trim() === "Menunggu";
        if (samaEvent && samaAtlet && masihMenunggu) {
          return { success: "Konfirmasi pembayaran sudah terkirim sebelumnya (Menunggu Konfirmasi)." };
        }
      }
      sheet.appendRow([
        new Date(),
        "'" + String(paket.namaEvent).trim(),
        "'" + info.namaAtlet,
        nominal,
        paket.fotoBukti,
        "'Menunggu",
        "",
        "",
        "'" + String(sesi.username || "")
      ]);
      info.baris.forEach(function(r) {
        info.sheet.getRange(r, 9).setValue("'Menunggu Konfirmasi");
      });
      return { success: "Konfirmasi pembayaran lomba berhasil dikirim, menunggu verifikasi pelatih." };
    } catch (err) {
      return { error: err.toString() };
    }
  });
}

function getDaftarKonfirmasiBayarLombaCoach(token) {
  var sesi;
  try {
    sesi = butuhPeran(token, ["pelatih"]);
  } catch (e) {
    return { error: e.message };
  }
  try {
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    // Peta total tagihan per event+atlet dari PENDAFTARAN_LOMBA.
    var mapTagihan = {};
    var totalTagihanSemua = 0;
    var totalLunas = 0;
    var sheetP = ss.getSheetByName("PENDAFTARAN_LOMBA");
    if (sheetP) {
      var dataP = sheetP.getDataRange().getDisplayValues();
      for (var p = 1; p < dataP.length; p++) {
        var evP = String(dataP[p][0] || "").replace(/^'/, "").trim();
        var namaP = String(dataP[p][1] || "").replace(/^'/, "").trim();
        if (!evP || !namaP) continue;
        var biaya = parseInt(String(dataP[p][7] || "").replace(/[^0-9]/g, ""), 10) || 0;
        var kunci = evP.toLowerCase() + "|" + normalisasiNama(namaP);
        mapTagihan[kunci] = (mapTagihan[kunci] || 0) + biaya;
        totalTagihanSemua += biaya;
        if (String(dataP[p][8] || "").replace(/^'/, "").trim() === "Lunas") totalLunas += biaya;
      }
    }
    var daftar = [];
    var riwayat = [];
    var sheet = ss.getSheetByName("KONFIRMASI_BAYAR_LOMBA");
    if (sheet) {
      var data = sheet.getDataRange().getDisplayValues();
      var dataNilai = sheet.getDataRange().getValues();
      var tzRiwayat = ss.getSpreadsheetTimeZone();
      for (var i = 1; i < data.length; i++) {
        var statusK = String(data[i][5] || "").replace(/^'/, "").trim();
        if (statusK === "Diterima" || statusK === "Ditolak") {
          var wv = dataNilai[i][7];
          riwayat.push({
            rowIndex: i + 1,
            timestamp: String(data[i][0] || ""),
            namaEvent: String(data[i][1] || "").replace(/^'/, "").trim(),
            namaAtlet: String(data[i][2] || "").replace(/^'/, "").trim(),
            nominal: Number(String(data[i][3] || "").replace(/[^0-9]/g, "")) || 0,
            fotoBukti: String(data[i][4] || ""),
            statusKonfirmasi: statusK,
            diverifikasiOleh: String(data[i][6] || "").replace(/^'/, "").trim(),
            waktuVerifikasi: (wv instanceof Date) ? Utilities.formatDate(wv, tzRiwayat, "dd/MM/yyyy HH:mm") : String(data[i][7] || "")
          });
          continue;
        }
        if (statusK !== "Menunggu") continue;
        var namaEvent = String(data[i][1] || "").replace(/^'/, "").trim();
        var namaAtlet = String(data[i][2] || "").replace(/^'/, "").trim();
        daftar.push({
          rowIndex: i + 1,
          timestamp: String(data[i][0] || ""),
          namaEvent: namaEvent,
          namaAtlet: namaAtlet,
          nominal: Number(String(data[i][3] || "").replace(/[^0-9]/g, "")) || 0,
          totalTagihan: mapTagihan[namaEvent.toLowerCase() + "|" + normalisasiNama(namaAtlet)] || 0,
          fotoBukti: String(data[i][4] || ""),
          statusKonfirmasi: statusK,
          usernameWali: String(data[i][8] || "").replace(/^'/, "").trim()
        });
      }
      daftar.reverse();
      riwayat.reverse();
      if (riwayat.length > 50) riwayat = riwayat.slice(0, 50);
    }
    return {
      daftar: daftar,
      riwayat: riwayat,
      ringkasan: {
        menunggu: daftar.length,
        totalLunas: totalLunas,
        totalTagihan: totalTagihanSemua
      }
    };
  } catch (err) {
    return { error: err.toString() };
  }
}

function prosesVerifikasiBayarLombaCoach(token, rowIndex, keputusan) {
  var sesi;
  try {
    sesi = butuhPeran(token, ["pelatih"]);
  } catch (e) {
    return { error: e.message };
  }
  var statusBaru = String(keputusan || "").trim();
  if (statusBaru !== "Diterima" && statusBaru !== "Ditolak") return { error: "Keputusan tidak valid." };
  return denganLock(function() {
    try {
      var sheet = getKonfirmasiBayarLombaSheet_();
      var baris = Number(rowIndex);
      if (!(baris > 1) || baris % 1 !== 0 || baris > sheet.getLastRow()) {
        return { error: "Baris konfirmasi tidak valid." };
      }
      var data = sheet.getDataRange().getDisplayValues();
      var statusLama = String(data[baris - 1][5] || "").replace(/^'/, "").trim();
      // Idempoten: yang sudah diproses tidak diubah lagi.
      if (statusLama !== "Menunggu") {
        return { success: "Konfirmasi ini sudah diproses sebelumnya (" + statusLama + ")." };
      }
      var namaEvent = String(data[baris - 1][1] || "").replace(/^'/, "").trim();
      var namaAtlet = String(data[baris - 1][2] || "").replace(/^'/, "").trim();
      sheet.getRange(baris, 6).setValue("'" + statusBaru);
      sheet.getRange(baris, 7).setValue("'" + String(sesi.username || "pelatih"));
      sheet.getRange(baris, 8).setValue(new Date());
      // Sinkronkan STATUS_BAYAR semua baris pendaftaran atlet+event ini.
      var ss = SpreadsheetApp.getActiveSpreadsheet();
      var sheetP = ss.getSheetByName("PENDAFTARAN_LOMBA");
      if (sheetP) {
        var dataP = sheetP.getDataRange().getDisplayValues();
        var statusBayarBaru = statusBaru === "Diterima" ? "Lunas" : "Belum Lunas";
        for (var i = 1; i < dataP.length; i++) {
          var ev = String(dataP[i][0] || "").replace(/^'/, "").trim();
          var nama = String(dataP[i][1] || "").replace(/^'/, "").trim();
          if (ev.toLowerCase() === namaEvent.toLowerCase() &&
              normalisasiNama(nama) === normalisasiNama(namaAtlet)) {
            sheetP.getRange(i + 1, 9).setValue("'" + statusBayarBaru);
          }
        }
      }
      return { success: statusBaru === "Diterima"
        ? "Pembayaran lomba " + namaAtlet + " diterima, status menjadi Lunas."
        : "Konfirmasi pembayaran " + namaAtlet + " ditolak, status kembali Belum Lunas." };
    } catch (err) {
      return { error: err.toString() };
    }
  });
}

function getDaftarKonfirmasiSppCoach(token, bulanTahun) {
  var sesi;
  try {
    sesi = butuhPeran(token, ["pelatih"]);
  } catch (e) {
    return { error: e.message };
  }
  try {
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var sheet = ss.getSheetByName("PEMBAYARAN_SPP");
    if (!sheet) return [];
    var data = sheet.getDataRange().getDisplayValues();
    if (data.length < 2) return [];
    var headers = data[0];
    var idxPanggilan = getColumnIndex(headers, ["NAMA PANGGILAN", "NAMA_PANGGILAN"]);
    var idxLengkap = getColumnIndex(headers, ["NAMA LENGKAP", "NAMA LENGKAP"]);
    var idxBulan = getColumnIndex(headers, ["BULAN TAHUN", "BULAN_TAHUN", "BULAN"]);
    var idxNominal = getColumnIndex(headers, ["NOMINAL"]);
    var idxStatus = getColumnIndex(headers, ["STATUS"]);
    var idxCatatan = getColumnIndex(headers, ["CATATAN"]);
    var idxFoto = getColumnIndex(headers, ["FOTO BUKTI", "FOTO_BUKTI"]);
    if (idxPanggilan === -1) idxPanggilan = 1;
    if (idxLengkap === -1) idxLengkap = 2;
    if (idxBulan === -1) idxBulan = 3;
    if (idxNominal === -1) idxNominal = 4;
    if (idxStatus === -1) idxStatus = 5;
    if (idxCatatan === -1) idxCatatan = 6;
    if (idxFoto === -1) idxFoto = 7;

    var filterBulan = bulanTahun ? formatBulanTahunIndonesia(bulanTahun) : "";
    var hasil = [];
    for (var i = 1; i < data.length; i++) {
      var bulanFmt = formatBulanTahunIndonesia(data[i][idxBulan]);
      if (filterBulan && normalisasiNama(bulanFmt) !== normalisasiNama(filterBulan)) continue;
      hasil.push({
        rowIndex: i + 1,
        timestamp: data[i][0],
        namaPanggilan: String(data[i][idxPanggilan] || ""),
        namaLengkap: String(data[i][idxLengkap] || ""),
        bulanTahun: bulanFmt,
        nominal: data[i][idxNominal],
        status: String(data[i][idxStatus] || ""),
        catatan: String(data[i][idxCatatan] || ""),
        fotoBukti: String(data[i][idxFoto] || "")
      });
    }
    hasil.reverse();
    return hasil;
  } catch (err) {
    return { error: err.toString() };
  }
}

function getHistoriSppSpesifikAtlet(token, nama) {
  var sesi;
  try {
    sesi = butuhPeran(token, ["pelatih", "wali"]);
  } catch (e) {
    return { error: e.message };
  }
  try {
    var namaLengkap = "";
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var sheetProfil = ss.getSheetByName("PROFIL_ATLET") || ss.getSheetByName("PROFIL");
    if (sheetProfil) {
      var pData = sheetProfil.getDataRange().getDisplayValues();
      for (var p = 1; p < pData.length; p++) {
        if (normalisasiNama(pData[p][0]) === normalisasiNama(nama)) { namaLengkap = String(pData[p][1] || ""); break; }
        if (normalisasiNama(pData[p][1]) === normalisasiNama(nama)) { namaLengkap = String(pData[p][1] || ""); break; }
      }
    }
    if (!bolehAksesAtlet(sesi, nama, namaLengkap)) return { error: "AKSES_DITOLAK" };
    var sheet = ss.getSheetByName("PEMBAYARAN_SPP");
    if (!sheet) return [];
    var data = sheet.getDataRange().getDisplayValues();
    if (data.length < 2) return [];
    var headers = data[0];
    var idxPanggilan = getColumnIndex(headers, ["NAMA PANGGILAN", "NAMA_PANGGILAN"]);
    var idxLengkap = getColumnIndex(headers, ["NAMA LENGKAP", "NAMA LENGKAP"]);
    var idxBulan = getColumnIndex(headers, ["BULAN TAHUN", "BULAN_TAHUN", "BULAN"]);
    var idxNominal = getColumnIndex(headers, ["NOMINAL"]);
    var idxStatus = getColumnIndex(headers, ["STATUS"]);
    var idxCatatan = getColumnIndex(headers, ["CATATAN"]);
    if (idxPanggilan === -1) idxPanggilan = 1;
    if (idxLengkap === -1) idxLengkap = 2;
    if (idxBulan === -1) idxBulan = 3;
    if (idxNominal === -1) idxNominal = 4;
    if (idxStatus === -1) idxStatus = 5;
    if (idxCatatan === -1) idxCatatan = 6;
    var kunci = normalisasiNama(nama);
    var kunciLengkap = normalisasiNama(namaLengkap);
    var hasil = [];
    for (var i = 1; i < data.length; i++) {
      var pN = normalisasiNama(data[i][idxPanggilan]);
      var lN = normalisasiNama(data[i][idxLengkap]);
      // Pencocokan PERSIS dari panggilan maupun lengkap.
      if (pN !== kunci && lN !== kunci && pN !== kunciLengkap && lN !== kunciLengkap) continue;
      hasil.push({
        rowIndex: i + 1,
        timestamp: data[i][0],
        namaPanggilan: String(data[i][idxPanggilan] || ""),
        namaLengkap: String(data[i][idxLengkap] || ""),
        bulanTahun: formatBulanTahunIndonesia(data[i][idxBulan]),
        nominal: data[i][idxNominal],
        status: String(data[i][idxStatus] || ""),
        catatan: String(data[i][idxCatatan] || "")
      });
    }
    hasil.reverse();
    return hasil;
  } catch (err) {
    return { error: err.toString() };
  }
}

function getRekapMatriksSppAdmin(token, tahun) {
  var sesi;
  try {
    sesi = butuhPeran(token, ["pelatih"]);
  } catch (e) {
    return { error: e.message };
  }
  try {
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var sheetProfil = ss.getSheetByName("PROFIL_ATLET") || ss.getSheetByName("PROFIL");
    var sheet = ss.getSheetByName("PEMBAYARAN_SPP");
    var tahunTarget = parseInt(tahun, 10) || new Date().getFullYear();
    var namaBulan = ["Januari", "Februari", "Maret", "April", "Mei", "Juni", "Juli", "Agustus", "September", "Oktober", "November", "Desember"];

    var daftar = [];
    var indeks = {};
    if (sheetProfil) {
      var pData = sheetProfil.getDataRange().getDisplayValues();
      var idxStatusP = getColumnIndex(pData[0], ["STATUS", "STATUS_PERSETUJUAN"]);
      for (var p = 1; p < pData.length; p++) {
        var panggilan = String(pData[p][0] || "").trim().toUpperCase();
        var lengkap = String(pData[p][1] || "").trim();
        if (!panggilan) continue;
        if (idxStatusP !== -1 && String(pData[p][idxStatusP] || "").trim().toUpperCase() === "MENUNGGU") continue;
        var matriks = {};
        for (var m = 0; m < 12; m++) matriks[namaBulan[m]] = "-";
        var baris = { namaPanggilan: panggilan, namaLengkap: lengkap || panggilan, matriks: matriks, totalLunas: 0 };
        for (var m2 = 0; m2 < 12; m2++) baris[namaBulan[m2]] = "-";
        indeks[normalisasiNama(panggilan)] = daftar.length;
        indeks[normalisasiNama(lengkap)] = daftar.length;
        daftar.push(baris);
      }
    }

    if (sheet) {
      var data = sheet.getDataRange().getDisplayValues();
      if (data.length > 1) {
        var headers = data[0];
        var idxPanggilan = getColumnIndex(headers, ["NAMA PANGGILAN", "NAMA_PANGGILAN"]);
        var idxLengkap = getColumnIndex(headers, ["NAMA LENGKAP", "NAMA LENGKAP"]);
        var idxBulan = getColumnIndex(headers, ["BULAN TAHUN", "BULAN_TAHUN", "BULAN"]);
        var idxStatus = getColumnIndex(headers, ["STATUS"]);
        if (idxPanggilan === -1) idxPanggilan = 1;
        if (idxLengkap === -1) idxLengkap = 2;
        if (idxBulan === -1) idxBulan = 3;
        if (idxStatus === -1) idxStatus = 5;
        for (var i = 1; i < data.length; i++) {
          var parsed = parseBulanTahun(data[i][idxBulan]);
          if (!parsed || parsed.tahun !== tahunTarget) continue;
          var kunci = normalisasiNama(data[i][idxPanggilan]);
          var kunciL = normalisasiNama(data[i][idxLengkap]);
          // Pencocokan PERSIS saja (tanpa fallback substring).
          var idx = indeks.hasOwnProperty(kunci) ? indeks[kunci] : (indeks.hasOwnProperty(kunciL) ? indeks[kunciL] : -1);
          if (idx === -1) continue;
          var bulanNama = namaBulan[parsed.bulanIndex];
          var statusBaru = String(data[i][idxStatus] || "").trim();
          if (!statusBaru) continue;
          var statusLama = daftar[idx].matriks[bulanNama];
          // Jangan timpa status LUNAS dengan baris duplikat.
          if (statusLama === "LUNAS" && statusBaru.toUpperCase() !== "LUNAS") continue;
          daftar[idx].matriks[bulanNama] = statusBaru;
          daftar[idx][bulanNama] = statusBaru;
        }
      }
    }

    for (var d = 0; d < daftar.length; d++) {
      var total = 0;
      for (var m3 = 0; m3 < 12; m3++) {
        if (String(daftar[d].matriks[namaBulan[m3]] || "").toUpperCase() === "LUNAS") total++;
      }
      daftar[d].totalLunas = total;
    }
    return daftar;
  } catch (err) {
    return { error: err.toString() };
  }
}

// v13.8.3 - Rekap bulanan SPP: semua atlet aktif + status bulan yang dipilih
// (LUNAS / PENDING VERIFIKASI / DITOLAK / BELUM BAYAR) + nominal + foto bukti.
function getRekapBulananSppAdmin(token, bulanTahun) {
  var sesi;
  try {
    sesi = butuhPeran(token, ["pelatih"]);
  } catch (e) {
    return { error: e.message };
  }
  try {
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var sheetProfil = ss.getSheetByName("PROFIL_ATLET") || ss.getSheetByName("PROFIL");
    var sheet = ss.getSheetByName("PEMBAYARAN_SPP");
    var bulanKunci = normalisasiNama(formatBulanTahunIndonesia(bulanTahun));
    var bulanTampil = formatBulanTahunIndonesia(bulanTahun);

    var daftar = [];
    var indeks = {};
    if (sheetProfil) {
      var pData = sheetProfil.getDataRange().getDisplayValues();
      var idxStatusP = getColumnIndex(pData[0], ["STATUS", "STATUS_PERSETUJUAN"]);
      for (var p = 1; p < pData.length; p++) {
        var panggilan = String(pData[p][0] || "").trim().toUpperCase();
        var lengkap = String(pData[p][1] || "").trim();
        if (!panggilan) continue;
        if (idxStatusP !== -1 && String(pData[p][idxStatusP] || "").trim().toUpperCase() === "MENUNGGU") continue;
        var baris = { namaPanggilan: panggilan, namaLengkap: lengkap || panggilan, status: "BELUM BAYAR", nominal: 0, fotoBukti: "", rowIndex: 0, catatan: "", _skor: 0 };
        indeks[normalisasiNama(panggilan)] = daftar.length;
        indeks[normalisasiNama(lengkap)] = daftar.length;
        daftar.push(baris);
      }
    }

    if (sheet) {
      var data = sheet.getDataRange().getDisplayValues();
      if (data.length > 1) {
        var headers = data[0];
        var idxPanggilan = getColumnIndex(headers, ["NAMA PANGGILAN", "NAMA_PANGGILAN"]);
        var idxLengkap = getColumnIndex(headers, ["NAMA LENGKAP", "NAMA LENGKAP"]);
        var idxBulan = getColumnIndex(headers, ["BULAN TAHUN", "BULAN_TAHUN", "BULAN"]);
        var idxNominal = getColumnIndex(headers, ["NOMINAL"]);
        var idxStatus = getColumnIndex(headers, ["STATUS"]);
        var idxCatatan = getColumnIndex(headers, ["CATATAN"]);
        var idxFoto = getColumnIndex(headers, ["FOTO BUKTI", "FOTO_BUKTI"]);
        if (idxPanggilan === -1) idxPanggilan = 1;
        if (idxLengkap === -1) idxLengkap = 2;
        if (idxBulan === -1) idxBulan = 3;
        if (idxNominal === -1) idxNominal = 4;
        if (idxStatus === -1) idxStatus = 5;
        if (idxCatatan === -1) idxCatatan = 6;
        if (idxFoto === -1) idxFoto = 7;
        for (var i = 1; i < data.length; i++) {
          if (normalisasiNama(formatBulanTahunIndonesia(data[i][idxBulan])) !== bulanKunci) continue;
          var kunci = normalisasiNama(data[i][idxPanggilan]);
          var kunciL = normalisasiNama(data[i][idxLengkap]);
          var idx = indeks.hasOwnProperty(kunci) ? indeks[kunci] : (indeks.hasOwnProperty(kunciL) ? indeks[kunciL] : -1);
          if (idx === -1) continue;
          var statusBaru = String(data[i][idxStatus] || "").trim().toUpperCase();
          if (!statusBaru) continue;
          // Prioritas baris: LUNAS (3) > PENDING VERIFIKASI (2) > DITOLAK (1).
          // Seri: baris berfoto menang; lalu baris terakhir menang.
          var skorBaru = statusBaru === "LUNAS" ? 3 : statusBaru === "PENDING VERIFIKASI" ? 2 : 1;
          var fotoBaru = String(data[i][idxFoto] || "");
          var lama = daftar[idx];
          var menang = skorBaru > lama._skor ||
            (skorBaru === lama._skor && fotoBaru && !lama.fotoBukti) ||
            (skorBaru === lama._skor && !!fotoBaru === !!lama.fotoBukti);
          if (!menang) continue;
          lama.status = statusBaru;
          lama.nominal = Number(data[i][idxNominal]) || 0;
          lama.fotoBukti = fotoBaru;
          lama.rowIndex = i + 1;
          lama.catatan = String(data[i][idxCatatan] || "");
          lama._skor = skorBaru;
        }
      }
    }

    var ringkasan = { lunas: 0, pending: 0, ditolak: 0, belum: 0, totalMasuk: 0 };
    for (var d = 0; d < daftar.length; d++) {
      var st = String(daftar[d].status || "").toUpperCase();
      if (st === "LUNAS") { ringkasan.lunas++; ringkasan.totalMasuk += Number(daftar[d].nominal) || 0; }
      else if (st === "PENDING VERIFIKASI") ringkasan.pending++;
      else if (st === "DITOLAK") ringkasan.ditolak++;
      else ringkasan.belum++;
      delete daftar[d]._skor;
    }
    return { bulan: bulanTampil, daftar: daftar, ringkasan: ringkasan };
  } catch (err) {
    return { error: err.toString() };
  }
}

// ====================================================
// MODUL PENGINGAT SPP OTOMATIS VIA WHATSAPP (v13.1)
// Sheet LOG_PENGINGAT_SPP kolom: TIMESTAMP, BULAN TAHUN,
// NAMA PANGGILAN, NAMA LENGKAP, NO HP, NOMINAL,
// STATUS KIRIM, PESAN.
// Aturan target (Ndaru, 24 Nov 2026): WA HANYA ke wali yang
// BELUM kirim bukti TF (tidak ada baris SPP bulan itu) atau
// buktinya DITOLAK admin. JANGAN ke PENDING VERIFIKASI
// (sudah kirim, menunggu admin) dan JANGAN ke LUNAS.
// Anti-dobel: pengingat untuk (atlet, bulan) yang sudah
// TERKIRIM di LOG tidak dikirim lagi, kecuali paksa=true.
// Jadwal + nominal BISA DIATUR PELATIH (Ndaru, 24 Nov 2026):
// tersimpan di Script Properties key PENGINGAT_SPP_JADWAL
// (JSON {tanggal:[5,20], jam:8, nominal:250000}); simpan
// pengaturan baru memasang ulang trigger bila sudah aktif.
// ====================================================

var NOMINAL_SPP_DEFAULT = 250000;

// Pengaturan jadwal + nominal pengingat (v13.1, bisa diatur pelatih
// dari kartu "Pengingat SPP Otomatis" di view-spp). Disimpan di
// Script Properties key PENGINGAT_SPP_JADWAL sebagai JSON:
// { tanggal: [5, 20], jam: 8, nominal: 250000 }.
// tanggal = tanggal kirim tiap bulan (1-28, maks 4 tanggal);
// jam = jam kirim 0-23 (zona waktu skrip);
// nominal = nominal fallback SPP (Rp) bila atlet belum punya
// nominal SPP terakhir.
var PENGINGAT_SPP_JADWAL_KEY = "PENGINGAT_SPP_JADWAL";
var PENGINGAT_SPP_JADWAL_DEFAULT = { tanggal: [5, 20], jam: 8, nominal: 250000 };

// Internal: normalisasi tanggal kirim (array / string "5, 20").
// Kembalikan {ok:true, tanggal:[...]} atau {ok:false, error:"..."}.
// Duplikat dibuang, hasil diurutkan menaik.
function normalisasiTanggalPengingat_(tanggal) {
  var daftar = tanggal;
  if (typeof tanggal === "string") {
    daftar = tanggal.split(/[,;\s]+/).filter(function (s) { return s !== ""; });
  }
  if (!Array.isArray(daftar)) return { ok: false, error: "Tanggal kirim harus berupa daftar tanggal (cth: 5, 20)." };
  if (daftar.length < 1) return { ok: false, error: "Tanggal kirim wajib diisi minimal 1 tanggal." };
  if (daftar.length > 4) return { ok: false, error: "Tanggal kirim maksimal 4 tanggal." };
  var bersih = [];
  for (var i = 0; i < daftar.length; i++) {
    var n = Number(daftar[i]);
    if (n !== Math.floor(n) || n < 1 || n > 28) {
      return { ok: false, error: "Tanggal kirim tidak valid: \"" + daftar[i] + "\". Isi 1-4 tanggal, tiap tanggal 1-28 (maks 28 supaya jalan tiap bulan termasuk Februari)." };
    }
    if (bersih.indexOf(n) === -1) bersih.push(n);
  }
  bersih.sort(function (a, b) { return a - b; });
  return { ok: true, tanggal: bersih };
}

// Internal: validasi objek pengaturan (dipakai simpan + baca).
// Bidang yang tidak ada (undefined/null) diisi dari `dasar`
// (pengaturan tersimpan saat ini saat simpan; default saat baca)
// — jadi simpan parsial aman dan tidak ada yang tersimpan
// setengah-setengah. Kembalikan {ok:true, bersih:{tanggal, jam,
// nominal}} atau {ok:false, error:"..."}.
function validasiPengaturanPengingatSpp_(pengaturan, dasar) {
  if (!pengaturan || typeof pengaturan !== "object" || Array.isArray(pengaturan)) {
    return { ok: false, error: "Pengaturan tidak valid." };
  }
  var dasarOk = dasar || PENGINGAT_SPP_JADWAL_DEFAULT;
  var tanggalIn = (pengaturan.tanggal === undefined || pengaturan.tanggal === null) ? dasarOk.tanggal : pengaturan.tanggal;
  var tgl = normalisasiTanggalPengingat_(tanggalIn);
  if (!tgl.ok) return { ok: false, error: tgl.error };
  var jamIn = (pengaturan.jam === undefined || pengaturan.jam === null) ? dasarOk.jam : pengaturan.jam;
  var jam = Number(jamIn);
  if (jam !== Math.floor(jam) || jam < 0 || jam > 23) {
    return { ok: false, error: "Jam kirim tidak valid: \"" + jamIn + "\". Isi jam 0-23." };
  }
  var nomIn = (pengaturan.nominal === undefined || pengaturan.nominal === null) ? dasarOk.nominal : pengaturan.nominal;
  var nominal = Number(nomIn);
  if (nominal !== Math.floor(nominal) || nominal <= 0) {
    return { ok: false, error: "Nominal tidak valid: \"" + nomIn + "\". Isi nominal Rp lebih dari 0." };
  }
  return { ok: true, bersih: { tanggal: tgl.tanggal, jam: jam, nominal: nominal } };
}

// Internal: baca pengaturan tersimpan (fallback ke default bila
// belum ada, rusak, atau per-bidang tidak valid).
function bacaPengaturanPengingatSpp_() {
  var def = PENGINGAT_SPP_JADWAL_DEFAULT;
  var hasil = { tanggal: def.tanggal.slice(), jam: def.jam, nominal: def.nominal };
  try {
    var mentah = PropertiesService.getScriptProperties().getProperty(PENGINGAT_SPP_JADWAL_KEY);
    if (!mentah) return hasil;
    var obj = JSON.parse(mentah);
    if (!obj || typeof obj !== "object") return hasil;
    var v = validasiPengaturanPengingatSpp_(obj);
    if (v.ok) return v.bersih;
    // Per-bidang: pakai yang valid, yang tidak valid pakai default.
    if (obj.tanggal !== undefined && obj.tanggal !== null) {
      var tgl = normalisasiTanggalPengingat_(obj.tanggal);
      if (tgl.ok) hasil.tanggal = tgl.tanggal;
    }
    if (obj.jam !== undefined && obj.jam !== null) {
      var jm = Number(obj.jam);
      if (jm === Math.floor(jm) && jm >= 0 && jm <= 23) hasil.jam = jm;
    }
    if (obj.nominal !== undefined && obj.nominal !== null) {
      var nom = Number(obj.nominal);
      if (nom === Math.floor(nom) && nom > 0) hasil.nominal = nom;
    }
    return hasil;
  } catch (err) {
    return hasil;
  }
}

// Internal: nominal fallback SPP dari pengaturan tersimpan
// (bukan lagi hardcode). Bila PropertiesService gagal dibaca,
// pakai NOMINAL_SPP_DEFAULT.
function nominalDefaultPengingatSpp_() {
  try {
    return bacaPengaturanPengingatSpp_().nominal;
  } catch (err) {
    return NOMINAL_SPP_DEFAULT;
  }
}

function getLogPengingatSppSheet() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheet = ss.getSheetByName("LOG_PENGINGAT_SPP");
  if (!sheet) {
    sheet = ss.insertSheet("LOG_PENGINGAT_SPP");
    sheet.appendRow(["TIMESTAMP", "BULAN TAHUN", "NAMA PANGGILAN", "NAMA LENGKAP", "NO HP", "NOMINAL", "STATUS KIRIM", "PESAN"]);
  }
  return sheet;
}

// Internal: daftar atlet dari PROFIL_ATLET/PROFIL:
// [{namaPanggilan, namaLengkap, noHp}]
function bacaDaftarAtletPengingat_() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheet = ss.getSheetByName("PROFIL_ATLET") || ss.getSheetByName("PROFIL");
  var daftar = [];
  if (!sheet) return daftar;
  var data = sheet.getDataRange().getDisplayValues();
  if (data.length < 2) return daftar;
  var headers = data[0];
  var idxPanggilan = getColumnIndex(headers, ["NAMA PANGGILAN", "NAMA_PANGGILAN"]);
  var idxLengkap = getColumnIndex(headers, ["NAMA LENGKAP", "NAMA LENGKAP"]);
  var idxHp = getColumnIndex(headers, ["NOMOR HP", "NOMOR_HP", "NO_HP", "NO HP", "NO_WA", "HP_WALI"]);
  if (idxPanggilan === -1) idxPanggilan = 0;
  if (idxLengkap === -1) idxLengkap = 1;
  if (idxHp === -1) idxHp = 7;
  var idxStatus = idxStatusProfil_(headers);
  for (var i = 1; i < data.length; i++) {
    var panggilan = String(data[i][idxPanggilan] || "").trim().toUpperCase();
    if (!panggilan) continue;
    if (isPendaftarMenunggu_(data[i], idxStatus)) continue;
    var noHp = (idxHp !== -1 && idxHp < data[i].length) ? String(data[i][idxHp] || "").replace(/'/g, "").trim() : "";
    daftar.push({
      namaPanggilan: panggilan,
      namaLengkap: String(data[i][idxLengkap] || "").trim() || panggilan,
      noHp: noHp
    });
  }
  return daftar;
}

// Internal: peta status SPP bulan `bulanFmt` per atlet.
// Kunci: nama ternormalisasi (panggilan & lengkap) ->
// {status, nominal}. LUNAS bersifat sticky (tidak ditimpa
// baris duplikat non-LUNAS, pola yang sama dengan
// getRekapMatriksSppAdmin); selain itu baris terakhir menang
// (mis. wali kirim ulang setelah DITOLAK -> PENDING).
function bacaStatusSppBulan_(bulanFmt) {
  var peta = {};
  var sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName("PEMBAYARAN_SPP");
  if (!sheet) return peta;
  var data = sheet.getDataRange().getDisplayValues();
  if (data.length < 2) return peta;
  var headers = data[0];
  var idxPanggilan = getColumnIndex(headers, ["NAMA PANGGILAN", "NAMA_PANGGILAN"]);
  var idxLengkap = getColumnIndex(headers, ["NAMA LENGKAP", "NAMA LENGKAP"]);
  var idxBulan = getColumnIndex(headers, ["BULAN TAHUN", "BULAN_TAHUN", "BULAN"]);
  var idxNominal = getColumnIndex(headers, ["NOMINAL"]);
  var idxStatus = getColumnIndex(headers, ["STATUS"]);
  if (idxPanggilan === -1) idxPanggilan = 1;
  if (idxLengkap === -1) idxLengkap = 2;
  if (idxBulan === -1) idxBulan = 3;
  if (idxNominal === -1) idxNominal = 4;
  if (idxStatus === -1) idxStatus = 5;
  var kunciBulan = normalisasiNama(bulanFmt);
  for (var i = 1; i < data.length; i++) {
    if (normalisasiNama(formatBulanTahunIndonesia(data[i][idxBulan])) !== kunciBulan) continue;
    var status = String(data[i][idxStatus] || "").trim().toUpperCase();
    if (!status) continue;
    var nominal = Number(data[i][idxNominal]);
    var entri = { status: status, nominal: isNaN(nominal) ? 0 : nominal };
    var kunciList = [normalisasiNama(data[i][idxPanggilan]), normalisasiNama(data[i][idxLengkap])];
    for (var k = 0; k < kunciList.length; k++) {
      var kunci = kunciList[k];
      if (!kunci) continue;
      var lama = peta[kunci];
      if (lama && lama.status === "LUNAS" && status !== "LUNAS") continue;
      peta[kunci] = entri;
    }
  }
  return peta;
}

// Internal: nominal SPP terakhir tiap atlet (baris terbaru di
// PEMBAYARAN_SPP, semua bulan). Kunci nama ternormalisasi ->
// nominal. Dipakai bila atlet belum punya baris di bulan target.
function bacaNominalTerakhirSpp_() {
  var peta = {};
  var sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName("PEMBAYARAN_SPP");
  if (!sheet) return peta;
  var data = sheet.getDataRange().getDisplayValues();
  if (data.length < 2) return peta;
  var headers = data[0];
  var idxPanggilan = getColumnIndex(headers, ["NAMA PANGGILAN", "NAMA_PANGGILAN"]);
  var idxLengkap = getColumnIndex(headers, ["NAMA LENGKAP", "NAMA LENGKAP"]);
  var idxNominal = getColumnIndex(headers, ["NOMINAL"]);
  if (idxPanggilan === -1) idxPanggilan = 1;
  if (idxLengkap === -1) idxLengkap = 2;
  if (idxNominal === -1) idxNominal = 4;
  for (var i = 1; i < data.length; i++) {
    var nominal = Number(data[i][idxNominal]);
    if (!(nominal > 0)) continue;
    var kunciList = [normalisasiNama(data[i][idxPanggilan]), normalisasiNama(data[i][idxLengkap])];
    for (var k = 0; k < kunciList.length; k++) {
      if (kunciList[k]) peta[kunciList[k]] = nominal;
    }
  }
  return peta;
}

// Internal: himpunan nama (ternormalisasi) yang SUDAH TERKIRIM
// pengingatnya untuk `bulanFmt` (dari LOG_PENGINGAT_SPP).
// Hanya STATUS KIRIM "TERKIRIM" yang menghalangi kirim ulang;
// baris GAGAL boleh dicoba lagi.
function bacaSudahDiingatkan_(bulanFmt) {
  var sudah = {};
  var sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName("LOG_PENGINGAT_SPP");
  if (!sheet) return sudah;
  var data = sheet.getDataRange().getDisplayValues();
  if (data.length < 2) return sudah;
  var headers = data[0];
  var idxBulan = getColumnIndex(headers, ["BULAN TAHUN", "BULAN_TAHUN", "BULAN"]);
  var idxPanggilan = getColumnIndex(headers, ["NAMA PANGGILAN", "NAMA_PANGGILAN"]);
  var idxLengkap = getColumnIndex(headers, ["NAMA LENGKAP", "NAMA LENGKAP"]);
  var idxStatus = getColumnIndex(headers, ["STATUS KIRIM", "STATUS_KIRIM", "STATUS"]);
  if (idxBulan === -1) idxBulan = 1;
  if (idxPanggilan === -1) idxPanggilan = 2;
  if (idxLengkap === -1) idxLengkap = 3;
  if (idxStatus === -1) idxStatus = 6;
  var kunciBulan = normalisasiNama(bulanFmt);
  for (var i = 1; i < data.length; i++) {
    if (normalisasiNama(formatBulanTahunIndonesia(data[i][idxBulan])) !== kunciBulan) continue;
    if (String(data[i][idxStatus] || "").trim().toUpperCase() !== "TERKIRIM") continue;
    sudah[normalisasiNama(data[i][idxPanggilan])] = true;
    sudah[normalisasiNama(data[i][idxLengkap])] = true;
  }
  return sudah;
}

// Internal: bangun daftar pengingat untuk `bulanFmt`.
// Mengembalikan {bulanTahun, daftar, ringkasan}.
// perluDiingatkan = true HANYA untuk status BELUM ADA atau
// DITOLAK DAN punya nomor HP.
function hitungDaftarPengingatSpp_(bulanFmt) {
  var atlet = bacaDaftarAtletPengingat_();
  var statusBulan = bacaStatusSppBulan_(bulanFmt);
  var nominalTerakhir = bacaNominalTerakhirSpp_();
  var sudah = bacaSudahDiingatkan_(bulanFmt);
  var nominalDefault = nominalDefaultPengingatSpp_();
  var daftar = [];
  var ringkasan = { total: 0, perluDiingatkan: 0, sudahDiingatkan: 0, lunas: 0, pending: 0, ditolak: 0, belumAda: 0, tanpaHp: 0 };
  for (var i = 0; i < atlet.length; i++) {
    var a = atlet[i];
    var kunci = normalisasiNama(a.namaPanggilan);
    var kunciL = normalisasiNama(a.namaLengkap);
    var entri = statusBulan[kunci] || statusBulan[kunciL] || null;
    var status = entri ? entri.status : "BELUM ADA";
    var nominal = (entri && entri.nominal > 0) ? entri.nominal : (nominalTerakhir[kunci] || nominalTerakhir[kunciL] || nominalDefault);
    var sudahDiingatkan = !!(sudah[kunci] || sudah[kunciL]);
    var perlu = false;
    var alasan = "";
    if (!a.noHp) {
      alasan = "Nomor HP wali tidak ada — dilewati.";
    } else if (status === "LUNAS") {
      alasan = "Sudah LUNAS bulan ini.";
    } else if (status === "PENDING VERIFIKASI") {
      alasan = "Sudah kirim bukti — menunggu verifikasi admin.";
    } else if (status === "DITOLAK") {
      perlu = true;
      alasan = "Bukti ditolak admin — mohon kirim ulang.";
    } else {
      perlu = true;
      alasan = "Belum ada konfirmasi SPP bulan ini.";
    }
    if (sudahDiingatkan && perlu) alasan = alasan + " (Sudah diingatkan bulan ini.)";
    ringkasan.total++;
    if (status === "LUNAS") ringkasan.lunas++;
    else if (status === "PENDING VERIFIKASI") ringkasan.pending++;
    else if (status === "DITOLAK") ringkasan.ditolak++;
    else ringkasan.belumAda++;
    if (!a.noHp) ringkasan.tanpaHp++;
    if (perlu) ringkasan.perluDiingatkan++;
    if (sudahDiingatkan) ringkasan.sudahDiingatkan++;
    daftar.push({
      namaPanggilan: a.namaPanggilan,
      namaLengkap: a.namaLengkap,
      noHp: a.noHp,
      statusBulan: status,
      nominal: nominal,
      perluDiingatkan: perlu,
      alasan: alasan,
      sudahDiingatkan: sudahDiingatkan
    });
  }
  return { bulanTahun: bulanFmt, daftar: daftar, ringkasan: ringkasan };
}

// Internal: susun teks WA pengingat untuk satu atlet.
// Varian DITOLAK: bukti belum dapat diterima, mohon kirim ulang.
function susunPesanPengingatSpp_(item, bulanFmt) {
  var nominalRp = "Rp " + Number(item.nominal || nominalDefaultPengingatSpp_()).toLocaleString("id-ID");
  var sapaan = "Yth. Wali/Orang Tua dari *" + String(item.namaLengkap || item.namaPanggilan).toUpperCase() + "*,";
  // v13.8.4 - rekening pembayaran klub (a.n. UNTUNG SUBAGIYO, head coach).
  var rekening = "\n*Transfer ke:*\nBPD: 3013026539\nBNI: 0221415119\nDANA: 085227809309\na.n. UNTUNG SUBAGIYO\n";
  if (item.statusBulan === "DITOLAK") {
    return "🔔 *PENGINGAT SPP ACS BANJARNEGARA*\n\n" + sapaan + "\n\n" +
      "Bukti pembayaran SPP bulan *" + bulanFmt + "* (" + nominalRp + ") belum dapat kami terima, mohon transfer ulang ke rekening berikut lalu kirim ulang bukti transfer yang jelas melalui menu SPP di aplikasi Rapot Digital ACS.\n" + rekening + "\n" +
      "Terima kasih 🙏\n\n_Pesan ini otomatis dikirim oleh Cybermin ACS HUB Banjarnegara_";
  }
  return "🔔 *PENGINGAT SPP ACS BANJARNEGARA*\n\n" + sapaan + "\n\n" +
    "SPP bulan *" + bulanFmt + "* (" + nominalRp + ") belum kami terima konfirmasi pembayarannya. Mohon transfer ke rekening berikut lalu kirim bukti transfer melalui menu SPP di aplikasi Rapot Digital ACS.\n" + rekening + "\n" +
    "Terima kasih 🙏\n\n_Pesan ini otomatis dikirim oleh Cybermin ACS HUB Banjarnegara_";
}

// Internal: tulis satu baris ke LOG_PENGINGAT_SPP.
function tulisLogPengingatSpp_(bulanFmt, item, statusKirim, pesan) {
  var sheet = getLogPengingatSppSheet();
  sheet.appendRow([
    new Date(),
    "'" + bulanFmt,
    "'" + String(item.namaPanggilan || "").toUpperCase(),
    "'" + String(item.namaLengkap || ""),
    "'" + String(item.noHp || ""),
    item.nominal,
    "'" + statusKirim,
    "'" + String(pesan || "").substring(0, 1000)
  ]);
}

// Preview daftar pengingat SPP bulan tertentu (pelatih only).
// Tidak mengirim WA apa pun.
function getDaftarPengingatSpp(token, bulanTahun) {
  var sesi;
  try {
    sesi = butuhPeran(token, ["pelatih"]);
  } catch (e) {
    return { error: e.message };
  }
  try {
    var bulanFmt = formatBulanTahunIndonesia(bulanTahun);
    if (!parseBulanTahun(bulanFmt)) return { error: "Bulan tidak valid. Pilih bulan (cth: 2026-11)." };
    return hitungDaftarPengingatSpp_(bulanFmt);
  } catch (err) {
    return { error: err.toString() };
  }
}

// Kirim pengingat SPP via WA Fonnte (pelatih only, dalam lock).
// daftarNamaPanggilan: array nama panggilan target; bila kosong /
// tidak diisi, kirim ke SEMUA yang perluDiingatkan.
// paksa=true: kirim ulang walau sudah ada TERKIRIM di LOG bulan itu.
// Setiap percobaan (TERKIRIM/GAGAL) ditulis ke LOG.
function kirimPengingatSpp(token, bulanTahun, daftarNamaPanggilan, paksa) {
  var sesi;
  try {
    sesi = butuhPeran(token, ["pelatih"]);
  } catch (e) {
    return { error: e.message };
  }
  var bulanFmt = formatBulanTahunIndonesia(bulanTahun);
  if (!parseBulanTahun(bulanFmt)) return { error: "Bulan tidak valid. Pilih bulan (cth: 2026-11)." };
  var paksaKirim = paksa === true || String(paksa) === "true";
  return denganLock(function() {
    try {
      var hitung = hitungDaftarPengingatSpp_(bulanFmt);
      var target = null;
      if (Array.isArray(daftarNamaPanggilan) && daftarNamaPanggilan.length > 0) {
        target = {};
        for (var t = 0; t < daftarNamaPanggilan.length; t++) target[normalisasiNama(daftarNamaPanggilan[t])] = true;
      }
      var hasil = [];
      var terkirim = 0, gagal = 0, dilewati = 0;
      for (var i = 0; i < hitung.daftar.length; i++) {
        var item = hitung.daftar[i];
        if (target && !target[normalisasiNama(item.namaPanggilan)] && !target[normalisasiNama(item.namaLengkap)]) continue;
        if (!item.perluDiingatkan) {
          dilewati++;
          hasil.push({ namaPanggilan: item.namaPanggilan, namaLengkap: item.namaLengkap, noHp: item.noHp, statusBulan: item.statusBulan, hasil: "DILEWATI", alasan: item.alasan });
          continue;
        }
        if (item.sudahDiingatkan && !paksaKirim) {
          dilewati++;
          hasil.push({ namaPanggilan: item.namaPanggilan, namaLengkap: item.namaLengkap, noHp: item.noHp, statusBulan: item.statusBulan, hasil: "DILEWATI", alasan: "Sudah diingatkan bulan ini (lihat LOG). Centang kirim ulang untuk mengirim lagi." });
          continue;
        }
        var pesan = susunPesanPengingatSpp_(item, bulanFmt);
        var statusKirim = kirimPesanFonnte(item.noHp, pesan);
        if (String(statusKirim).indexOf("WA Terkirim") !== -1) {
          terkirim++;
          tulisLogPengingatSpp_(bulanFmt, item, "TERKIRIM", pesan);
          hasil.push({ namaPanggilan: item.namaPanggilan, namaLengkap: item.namaLengkap, noHp: item.noHp, statusBulan: item.statusBulan, hasil: "TERKIRIM", alasan: "" });
        } else {
          gagal++;
          tulisLogPengingatSpp_(bulanFmt, item, "GAGAL", String(statusKirim));
          hasil.push({ namaPanggilan: item.namaPanggilan, namaLengkap: item.namaLengkap, noHp: item.noHp, statusBulan: item.statusBulan, hasil: "GAGAL", alasan: String(statusKirim) });
        }
      }
      return { bulanTahun: bulanFmt, terkirim: terkirim, gagal: gagal, dilewati: dilewati, hasil: hasil };
    } catch (err) {
      return { error: err.toString() };
    }
  });
}

// Kirim SATU WA uji ke nomor sembarang (pelatih only) — untuk
// memverifikasi gateway Fonnte sebelum kirim nyata.
// Normalisasi nomor (08xx -> 628xx) dilakukan di dalam
// kirimPesanFonnte; fungsi ini tidak menulis normalisasi sendiri.
// Bila WA terkirim, dicatat di LOG_PENGINGAT_SPP dengan STATUS
// "UJI" (bulan berjalan, NAMA "UJI") — status ini TIDAK PERNAH
// memblokir pengiriman nyata (hanya "TERKIRIM" yang memblokir,
// lihat bacaSudahDiingatkan_). Bila gagal / nomor tidak valid /
// token Fonnte belum diatur -> {error} dan TIDAK ada baris log.
function kirimPengingatSppUji(token, nomorHp) {
  var sesi;
  try {
    sesi = butuhPeran(token, ["pelatih"]);
  } catch (e) {
    return { error: e.message };
  }
  var nomor = String(nomorHp || "").trim();
  if (!nomor) return { error: "Nomor HP tujuan wajib diisi." };
  var pesan = "[UJI] Pengingat SPP Otomatis ACS — pesan uji gateway. Abaikan pesan ini.";
  var statusKirim = kirimPesanFonnte(nomor, pesan);
  if (String(statusKirim).indexOf("WA Terkirim") === -1) {
    return { error: String(statusKirim) };
  }
  try {
    var kini = new Date();
    var bulanFmt = formatBulanTahunIndonesia(kini.getFullYear() + "-" + ("0" + (kini.getMonth() + 1)).slice(-2));
    tulisLogPengingatSpp_(bulanFmt, { namaPanggilan: "UJI", namaLengkap: "UJI", noHp: nomor, nominal: 0 }, "UJI", pesan);
  } catch (e) {
    return { success: "WA uji terkirim ke " + nomor + " (catatan log gagal ditulis: " + e.toString() + ")." };
  }
  return { success: "WA uji terkirim ke " + nomor + ". Cek HP tujuan — pesan diawali [UJI]." };
}

// Log pengingat SPP terakhir (pelatih only). Default 20 baris.
function getLogPengingatSpp(token, limit) {
  var sesi;
  try {
    sesi = butuhPeran(token, ["pelatih"]);
  } catch (e) {
    return { error: e.message };
  }
  try {
    var sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName("LOG_PENGINGAT_SPP");
    if (!sheet) return [];
    var data = sheet.getDataRange().getDisplayValues();
    if (data.length < 2) return [];
    var headers = data[0];
    var idxBulan = getColumnIndex(headers, ["BULAN TAHUN", "BULAN_TAHUN", "BULAN"]);
    var idxPanggilan = getColumnIndex(headers, ["NAMA PANGGILAN", "NAMA_PANGGILAN"]);
    var idxLengkap = getColumnIndex(headers, ["NAMA LENGKAP", "NAMA LENGKAP"]);
    var idxHp = getColumnIndex(headers, ["NO HP", "NO_HP", "NOMOR HP", "NO HP"]);
    var idxNominal = getColumnIndex(headers, ["NOMINAL"]);
    var idxStatus = getColumnIndex(headers, ["STATUS KIRIM", "STATUS_KIRIM", "STATUS"]);
    var idxPesan = getColumnIndex(headers, ["PESAN"]);
    if (idxBulan === -1) idxBulan = 1;
    if (idxPanggilan === -1) idxPanggilan = 2;
    if (idxLengkap === -1) idxLengkap = 3;
    if (idxHp === -1) idxHp = 4;
    if (idxNominal === -1) idxNominal = 5;
    if (idxStatus === -1) idxStatus = 6;
    if (idxPesan === -1) idxPesan = 7;
    var batas = parseInt(limit, 10);
    if (!(batas > 0)) batas = 20;
    var hasil = [];
    for (var i = data.length - 1; i >= 1 && hasil.length < batas; i--) {
      hasil.push({
        timestamp: data[i][0],
        bulanTahun: String(data[i][idxBulan] || ""),
        namaPanggilan: String(data[i][idxPanggilan] || ""),
        namaLengkap: String(data[i][idxLengkap] || ""),
        noHp: String(data[i][idxHp] || ""),
        nominal: data[i][idxNominal],
        statusKirim: String(data[i][idxStatus] || ""),
        pesan: String(data[i][idxPesan] || "")
      });
    }
    return hasil;
  } catch (err) {
    return { error: err.toString() };
  }
}

// Entry point trigger bulanan (TANPA token — dipanggil ScriptApp).
// Bulan berjalan, kirim ke yang perluDiingatkan DAN belum ada
// baris TERKIRIM di LOG untuk (atlet, bulan) itu.
// Idempotent: jalan 2x di bulan yang sama tidak kirim dobel.
function jalankanPengingatSppOtomatis() {
  try {
    var sekarang = new Date();
    var bulanFmt = formatBulanTahunIndonesia(sekarang.getFullYear() + "-" + (sekarang.getMonth() + 1));
    var ringkasan = denganLock(function() {
      var hitung = hitungDaftarPengingatSpp_(bulanFmt);
      var terkirim = 0, gagal = 0, dilewati = 0;
      for (var i = 0; i < hitung.daftar.length; i++) {
        var item = hitung.daftar[i];
        if (!item.perluDiingatkan || item.sudahDiingatkan) { dilewati++; continue; }
        var pesan = susunPesanPengingatSpp_(item, bulanFmt);
        var statusKirim = kirimPesanFonnte(item.noHp, pesan);
        if (String(statusKirim).indexOf("WA Terkirim") !== -1) {
          terkirim++;
          tulisLogPengingatSpp_(bulanFmt, item, "TERKIRIM", pesan);
        } else {
          gagal++;
          tulisLogPengingatSpp_(bulanFmt, item, "GAGAL", String(statusKirim));
        }
      }
      return { bulanTahun: bulanFmt, terkirim: terkirim, gagal: gagal, dilewati: dilewati, totalAtlet: hitung.daftar.length };
    });
    return ringkasan;
  } catch (err) {
    return { error: err.toString() };
  }
}

// Internal: hapus semua trigger proyek yang handler-nya
// "jalankanPengingatSppOtomatis". Mengembalikan jumlah yang dihapus.
function hapusTriggerPengingatSppInternal_() {
  var semua = ScriptApp.getProjectTriggers();
  var dihapus = 0;
  for (var i = 0; i < semua.length; i++) {
    if (semua[i].getHandlerFunction() === "jalankanPengingatSppOtomatis") {
      ScriptApp.deleteTrigger(semua[i]);
      dihapus++;
    }
  }
  return dihapus;
}

// Internal: status trigger proyek ber-handler
// "jalankanPengingatSppOtomatis": {aktif, jumlah, trigger[]}.
function bacaStatusTriggerPengingatSpp_() {
  var semua = ScriptApp.getProjectTriggers();
  var aktif = [];
  for (var i = 0; i < semua.length; i++) {
    if (semua[i].getHandlerFunction() === "jalankanPengingatSppOtomatis") {
      aktif.push({ handler: semua[i].getHandlerFunction(), tipe: String(semua[i].getEventType()) });
    }
  }
  return { aktif: aktif.length > 0, jumlah: aktif.length, trigger: aktif };
}

// Pengaturan jadwal + nominal pengingat (pelatih only).
// Mengembalikan {tanggal, jam, nominal, triggerAktif, triggerDetail}.
function getPengaturanPengingatSpp(token) {
  var sesi;
  try {
    sesi = butuhPeran(token, ["pelatih"]);
  } catch (e) {
    return { error: e.message };
  }
  try {
    var pengaturan = bacaPengaturanPengingatSpp_();
    var st = bacaStatusTriggerPengingatSpp_();
    return { tanggal: pengaturan.tanggal, jam: pengaturan.jam, nominal: pengaturan.nominal, triggerAktif: st.aktif, triggerDetail: st };
  } catch (err) {
    return { error: err.toString() };
  }
}

// Simpan pengaturan jadwal + nominal pengingat (pelatih only).
// Validasi dulu — input tidak valid ditolak mentah-mentah, tidak ada
// yang tersimpan setengah-setengah. Bila trigger sedang terpasang,
// jadwal dipasang ulang otomatis dengan pengaturan baru, jadi
// pelatih tidak perlu klik "Pasang Jadwal Otomatis" lagi.
function simpanPengaturanPengingatSpp(token, pengaturan) {
  var sesi;
  try {
    sesi = butuhPeran(token, ["pelatih"]);
  } catch (e) {
    return { error: e.message };
  }
  try {
    var saatIni = bacaPengaturanPengingatSpp_();
    var v = validasiPengaturanPengingatSpp_(pengaturan, saatIni);
    if (!v.ok) return { error: v.error };
    PropertiesService.getScriptProperties().setProperty(PENGINGAT_SPP_JADWAL_KEY, JSON.stringify(v.bersih));
    var st = bacaStatusTriggerPengingatSpp_();
    var pesanTrigger = "Jadwal otomatis tidak aktif.";
    if (st.aktif) {
      try {
        pasangTriggerDariPengaturan_(v.bersih);
        pesanTrigger = "Jadwal otomatis dipasang ulang: tanggal " + v.bersih.tanggal.join(", ") + " jam " + v.bersih.jam + ":00.";
      } catch (errT) {
        return { error: "Pengaturan tersimpan, tetapi jadwal otomatis gagal dipasang ulang: " + errT.toString() + " Silakan klik \"Pasang Jadwal Otomatis\" lagi." };
      }
    }
    var stBaru = bacaStatusTriggerPengingatSpp_();
    return { success: "Pengaturan pengingat SPP disimpan (tanggal " + v.bersih.tanggal.join(", ") + ", jam " + v.bersih.jam + ":00, nominal Rp " + v.bersih.nominal.toLocaleString("id-ID") + "). " + pesanTrigger, pengaturan: v.bersih, triggerAktif: stBaru.aktif, triggerDetail: stBaru };
  } catch (err) {
    return { error: err.toString() };
  }
}

// Internal: hapus trigger lama + pasang satu trigger per tanggal
// pada jam yang diatur. Dipakai pasangTriggerPengingatSpp dan
// simpanPengaturanPengingatSpp (pasang ulang otomatis).
function pasangTriggerDariPengaturan_(pengaturan) {
  hapusTriggerPengingatSppInternal_();
  for (var i = 0; i < pengaturan.tanggal.length; i++) {
    ScriptApp.newTrigger("jalankanPengingatSppOtomatis").timeBased().onMonthDay(pengaturan.tanggal[i]).atHour(pengaturan.jam).create();
  }
  return pengaturan.tanggal.length;
}

// Pasang jadwal otomatis (pelatih only): satu trigger per tanggal
// yang diatur, pada jam yang diatur. Trigger lama dengan handler
// yang sama dihapus dulu (anti-dobel).
function pasangTriggerPengingatSpp(token) {
  var sesi;
  try {
    sesi = butuhPeran(token, ["pelatih"]);
  } catch (e) {
    return { error: e.message };
  }
  try {
    var pengaturan = bacaPengaturanPengingatSpp_();
    var jumlah = pasangTriggerDariPengaturan_(pengaturan);
    return { success: "Jadwal otomatis pengingat SPP dipasang: tanggal " + pengaturan.tanggal.join(", ") + " setiap bulan, jam " + pengaturan.jam + ":00 (" + jumlah + " trigger).", pengaturan: pengaturan };
  } catch (err) {
    return { error: err.toString() };
  }
}

// Hapus jadwal otomatis (pelatih only).
function hapusTriggerPengingatSpp(token) {
  var sesi;
  try {
    sesi = butuhPeran(token, ["pelatih"]);
  } catch (e) {
    return { error: e.message };
  }
  try {
    var jumlah = hapusTriggerPengingatSppInternal_();
    return { success: "Jadwal otomatis pengingat SPP dihapus (" + jumlah + " trigger)." };
  } catch (err) {
    return { error: err.toString() };
  }
}

// Status jadwal otomatis (pelatih only). Menyertakan tanggal, jam,
// dan nominal dari pengaturan tersimpan + jumlah trigger terpasang.
function getStatusTriggerPengingatSpp(token) {
  var sesi;
  try {
    sesi = butuhPeran(token, ["pelatih"]);
  } catch (e) {
    return { error: e.message };
  }
  try {
    var pengaturan = bacaPengaturanPengingatSpp_();
    var st = bacaStatusTriggerPengingatSpp_();
    return { aktif: st.aktif, jumlah: st.jumlah, trigger: st.trigger, tanggal: pengaturan.tanggal, jam: pengaturan.jam, nominal: pengaturan.nominal };
  } catch (err) {
    return { error: err.toString() };
  }
}

// ====================================================
// MODUL REGISTRASI ATLET BARU
// ====================================================

function simpanRegistrasiAtletBaru(token, paket) {
  var sesi;
  try {
    sesi = butuhPeran(token, ["pelatih"]);
  } catch (e) {
    return { error: e.message };
  }
  return denganLock(function() {
    try {
      var ss = SpreadsheetApp.getActiveSpreadsheet();
      var sheet = ss.getSheetByName("PROFIL_ATLET") || ss.getSheetByName("PROFIL");
      if (!sheet) {
        sheet = ss.insertSheet("PROFIL_ATLET");
        sheet.appendRow(["NAMA_PANGGILAN", "NAMA_LENGKAP", "GENDER", "TGL_LAHIR", "NISN", "NIK", "FOTO_BASE64", "NOMOR HP"]);
      }

      var keyNama = String(paket.namaPanggilan || "").toUpperCase().trim();
      var keyNorm = normalisasiNama(paket.namaPanggilan);
      if (!keyNorm) return { error: "Nama panggilan wajib diisi." };
      var data = sheet.getDataRange().getDisplayValues();
      for (var i = 1; i < data.length; i++) {
        if (normalisasiNama(data[i][0]) === keyNorm) {
          return { error: "Nama panggilan " + keyNama + " sudah terdaftar." };
        }
      }

      var rowContent = [
        "'" + keyNama,
        "'" + paket.namaLengkap,
        "'" + paket.gender,
        "'" + paket.tglLahir,
        "'" + (paket.nisn ? String(paket.nisn).replace(/'/g, '').trim() : ""),
        "'" + (paket.nik ? String(paket.nik).replace(/'/g, '').trim() : ""),
        paket.fotoBase64 || "",
        "'" + (paket.noHp ? String(paket.noHp).replace(/'/g, '').trim() : "")
      ];
      sheet.appendRow(rowContent);

      // Buat akun wali: password ACAK 8 karakter, simpan HANYA
      // hash-nya. Password asli hanya tampil sekali di hasil
      // fungsi ini dan tidak disimpan di mana pun.
      var passwordAcak = buatPasswordAcak();
      var userSheet = getUserAccountSheet();
      var uData = userSheet.getDataRange().getDisplayValues();
      var uHeaders = uData[0] || [];
      var idxUser = getColumnIndex(uHeaders, ["USERNAME"]);
      var idxHash = getColumnIndex(uHeaders, ["PASSWORD_HASH"]);
      var idxRole = getColumnIndex(uHeaders, ["ROLE"]);
      var idxAtlet = getColumnIndex(uHeaders, ["ATLET_KEY"]);
      var idxGanti = getColumnIndex(uHeaders, ["HARUS_GANTI_PASSWORD"]);
      if (idxUser === -1) idxUser = 0;
      if (idxHash === -1) idxHash = 1;
      if (idxRole === -1) idxRole = 2;
      if (idxAtlet === -1) idxAtlet = 3;
      if (idxGanti === -1) idxGanti = 4;
      var sudahAda = false;
      for (var u = 1; u < uData.length; u++) {
        if (String(uData[u][idxUser] || "").trim().toUpperCase() === keyNama) { sudahAda = true; break; }
      }
      if (!sudahAda) {
        userSheet.appendRow([keyNama, hitungHashSha256(passwordAcak), "wali", keyNama, "YA"]);
      }

      hapusCacheDaftarAtlet(keyNama);
      return { success: "Atlet baru " + keyNama + " berhasil didaftarkan dan akun wali dibuat.", username: keyNama, passwordSekali: passwordAcak };
    } catch (err) {
      return { error: err.toString() };
    }
  });
}

// ============================================================
// PENDAFTARAN ATLET BARU MANDIRI (wali daftar sendiri) — v13.8.0
// ============================================================

// Publik (tanpa token): pendaftaran atlet baru oleh wali sendiri.
// Username = nama panggilan (uppercase); password dipilih wali saat daftar;
// hanya hash SHA-256 yang disimpan (pola yang sama seperti prosesLogin).
// Atlet masuk dengan STATUS "MENUNGGU" dan TIDAK BISA login sampai pelatih
// menyetujui (lihat prosesLogin). NISN TIDAK diisi di sini — pelatih yang
// mengisi belakangan lewat Ubah Biodata. Semua field wajib kecuali NISN.
function daftarAtletBaruWali(paket) {
  return denganLock(function() {
    try {
      var namaPanggilan = String(paket.namaPanggilan || "").trim();
      var namaLengkap = String(paket.namaLengkap || "").trim();
      var gender = String(paket.gender || "").trim();
      var tglLahir = String(paket.tglLahir || "").trim();
      var nik = String(paket.nik || "").replace(/[^0-9]/g, "");
      var noHp = String(paket.noHp || "").trim();
      var fotoBase64 = String(paket.fotoBase64 || "").trim();
      var password = String(paket.password || "");
      if (!namaPanggilan || !namaLengkap || !gender || !tglLahir || !nik || !noHp || !fotoBase64 || !password) {
        return { error: "Semua kolom wajib diisi, termasuk foto atlet dan password." };
      }
      var gUp = gender.toUpperCase();
      if (gUp !== "LAKI-LAKI" && gUp !== "PEREMPUAN") return { error: "Jenis kelamin tidak valid." };
      if (nik.length !== 16) return { error: "NIK harus 16 digit angka." };
      if (password.length < 6) return { error: "Password minimal 6 karakter." };
      if (fotoBase64.length > 300000) return { error: "Ukuran foto terlalu besar (maksimal ~200 KB). Pilih foto lain." };
      var keyNama = namaPanggilan.toUpperCase();
      var keyNorm = normalisasiNama(namaPanggilan);
      if (!keyNorm) return { error: "Nama panggilan wajib diisi." };

      var ss = SpreadsheetApp.getActiveSpreadsheet();
      var sheet = ss.getSheetByName("PROFIL_ATLET") || ss.getSheetByName("PROFIL");
      if (!sheet) {
        sheet = ss.insertSheet("PROFIL_ATLET");
        sheet.appendRow(["NAMA_PANGGILAN", "NAMA_LENGKAP", "GENDER", "TGL_LAHIR", "NISN", "NIK", "FOTO_BASE64", "NOMOR HP", "STATUS", "TGL_DAFTAR"]);
      }
      // Tambah header STATUS + TGL_DAFTAR (kolom I, J) bila belum ada.
      var headers0 = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0];
      var idxStatus0 = getColumnIndex(headers0, ["STATUS", "STATUS_PERSETUJUAN"]);
      var idxDaftar0 = getColumnIndex(headers0, ["TGL_DAFTAR", "TANGGAL_DAFTAR"]);
      if (idxStatus0 === -1) {
        sheet.getRange(1, sheet.getLastColumn() + 1).setValue("STATUS");
        idxStatus0 = sheet.getLastColumn() - 1;
      }
      if (idxDaftar0 === -1) {
        sheet.getRange(1, sheet.getLastColumn() + 1).setValue("TGL_DAFTAR");
        idxDaftar0 = sheet.getLastColumn() - 1;
      }
      // Cek duplikat SEBELUM menulis apa pun (PROFIL_ATLET + USER_ACCOUNT).
      var data = sheet.getDataRange().getDisplayValues();
      for (var i = 1; i < data.length; i++) {
        if (normalisasiNama(data[i][0]) === keyNorm) {
          return { error: "Nama panggilan " + keyNama + " sudah terdaftar." };
        }
      }
      var userSheet = getUserAccountSheet();
      var uData = userSheet.getDataRange().getDisplayValues();
      var uHeaders = uData[0] || [];
      var idxUser = getColumnIndex(uHeaders, ["USERNAME"]);
      if (idxUser === -1) idxUser = 0;
      for (var u = 1; u < uData.length; u++) {
        if (String(uData[u][idxUser] || "").trim().toUpperCase() === keyNama) {
          return { error: "Nama panggilan " + keyNama + " sudah terdaftar." };
        }
      }

      var tglDaftar = Utilities.formatDate(new Date(), ss.getSpreadsheetTimeZone(), "yyyy-MM-dd");
      var rowContent = [
        "'" + keyNama,
        "'" + namaLengkap,
        "'" + gender,
        "'" + tglLahir,
        "",
        "'" + nik,
        fotoBase64,
        "'" + noHp.replace(/'/g, "").trim()
      ];
      while (rowContent.length < idxStatus0) rowContent.push("");
      rowContent[idxStatus0] = "MENUNGGU";
      while (rowContent.length < idxDaftar0) rowContent.push("");
      rowContent[idxDaftar0] = tglDaftar;
      sheet.appendRow(rowContent);
      // Buat akun wali: simpan HANYA hash password (pola login).
      // JANGAN pernah menulis password asli di log, Sheet, atau hasil fungsi.
      userSheet.appendRow([keyNama, hitungHashSha256(password), "wali", keyNama, "TIDAK"]);

      hapusCacheDaftarAtlet(keyNama);
      hapusCacheStatistikKlub_();
      return { success: "Pendaftaran terkirim — menunggu persetujuan pelatih.", username: keyNama };
    } catch (err) {
      return { error: err.toString() };
    }
  });
}

// Pelatih only: daftar pendaftar baru (STATUS "MENUNGGU") beserta foto.
// Dipakai kartu "Pendaftar Baru" di dashboard pelatih.
function getPendaftarBaru(token) {
  var sesi;
  try {
    sesi = butuhPeran(token, ["pelatih"]);
  } catch (e) {
    return { error: e.message };
  }
  try {
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var sheet = ss.getSheetByName("PROFIL_ATLET") || ss.getSheetByName("PROFIL");
    if (!sheet) return [];
    var data = sheet.getDataRange().getValues();
    if (data.length < 2) return [];
    var h = data[0];
    var idxP = getColumnIndex(h, ["NAMA_PANGGILAN", "PANGGILAN", "KEY"]);
    var idxL = getColumnIndex(h, ["NAMA_LENGKAP", "NAMA LENGKAP", "NAMA SISWA", "NAMA"]);
    var idxG = getColumnIndex(h, ["GENDER", "JENIS_KELAMIN", "JK"]);
    var idxT = getColumnIndex(h, ["TGL_LAHIR", "TANGGAL_LAHIR", "LAHIR", "TANGGAL LAHIR"]);
    var idxNk = getColumnIndex(h, ["NIK"]);
    var idxFt = getColumnIndex(h, ["FOTO_BASE64", "FOTO", "AVATAR"]);
    var idxHp = getColumnIndex(h, ["NOMOR HP", "NOMOR_HP", "NO_HP", "NO HP", "NO_WA", "HP_WALI"]);
    var idxS = idxStatusProfil_(h);
    var idxD = getColumnIndex(h, ["TGL_DAFTAR", "TANGGAL_DAFTAR"]);
    if (idxP === -1) idxP = 0;
    if (idxL === -1) idxL = 1;
    if (idxG === -1) idxG = 2;
    if (idxT === -1) idxT = 3;
    if (idxNk === -1) idxNk = 5;
    if (idxFt === -1) idxFt = 6;
    if (idxHp === -1) idxHp = 7;
    var tz = ss.getSpreadsheetTimeZone();
    var hasil = [];
    for (var i = 1; i < data.length; i++) {
      var row = data[i];
      if (idxS === -1 || String(row[idxS] || "").trim().toUpperCase() !== "MENUNGGU") continue;
      var panggilan = String(row[idxP] || "").trim().toUpperCase();
      if (!panggilan) continue;
      var rawTgl = row[idxT];
      var tglStr = (rawTgl instanceof Date) ? Utilities.formatDate(rawTgl, tz, "dd/MM/yyyy") : formatTanggalStr(rawTgl);
      hasil.push({
        panggilan: panggilan,
        lengkap: String(row[idxL] || panggilan).trim(),
        gender: String(row[idxG] || "-").trim(),
        tglLahir: tglStr,
        ku: hitungKUServer_(row[idxT]),
        nik: (idxNk !== -1 && row[idxNk] !== undefined && row[idxNk] !== "") ? String(row[idxNk]).replace(/'/g, "").trim() : "-",
        noHp: (idxHp !== -1 && row[idxHp]) ? String(row[idxHp]).replace(/'/g, "").trim() : "",
        foto: (idxFt !== -1 && row[idxFt]) ? normalisasiUrlFoto(String(row[idxFt]).trim()) : "",
        tglDaftar: (idxD !== -1 && row[idxD]) ? formatTanggalStr(row[idxD]) : ""
      });
    }
    return hasil;
  } catch (err) {
    return { error: err.toString() };
  }
}

// Pelatih only: setujui pendaftar baru (STATUS MENUNGGU -> AKTIF).
// Setelah ini wali sudah bisa login dengan password yang ia daftarkan.
function setujuiPendaftarBaru(token, keyNama) {
  var sesi;
  try {
    sesi = butuhPeran(token, ["pelatih"]);
  } catch (e) {
    return { error: e.message };
  }
  return denganLock(function() {
    try {
      var kunci = normalisasiNama(keyNama);
      if (!kunci) return { error: "Nama panggilan wajib diisi." };
      var ss = SpreadsheetApp.getActiveSpreadsheet();
      var sheet = ss.getSheetByName("PROFIL_ATLET") || ss.getSheetByName("PROFIL");
      if (!sheet) return { error: "Data atlet tidak ditemukan." };
      var data = sheet.getDataRange().getValues();
      if (data.length < 2) return { error: "Data atlet tidak ditemukan." };
      var idxP = getColumnIndex(data[0], ["NAMA_PANGGILAN", "PANGGILAN", "KEY"]);
      if (idxP === -1) idxP = 0;
      var idxS = idxStatusProfil_(data[0]);
      if (idxS === -1) return { error: "Kolom STATUS belum ada." };
      for (var i = 1; i < data.length; i++) {
        if (normalisasiNama(data[i][idxP]) === kunci) {
          if (String(data[i][idxS] || "").trim().toUpperCase() !== "MENUNGGU") {
            return { error: "Atlet ini bukan pendaftar baru." };
          }
          sheet.getRange(i + 1, idxS + 1).setValue("AKTIF");
          var nama = String(data[i][idxP] || "").trim().toUpperCase();
          hapusCacheDaftarAtlet(nama);
          hapusCacheStatistikKlub_();
          return { success: "Pendaftar " + nama + " disetujui — wali sudah bisa login.", username: nama };
        }
      }
      return { error: "Pendaftar tidak ditemukan." };
    } catch (err) {
      return { error: err.toString() };
    }
  });
}

// Pelatih only: tolak pendaftar baru — HAPUS baris PROFIL_ATLET + baris
// USER_ACCOUNT-nya, supaya nama panggilan bisa dipakai daftar ulang.
function tolakPendaftarBaru(token, keyNama) {
  var sesi;
  try {
    sesi = butuhPeran(token, ["pelatih"]);
  } catch (e) {
    return { error: e.message };
  }
  return denganLock(function() {
    try {
      var kunci = normalisasiNama(keyNama);
      if (!kunci) return { error: "Nama panggilan wajib diisi." };
      var ss = SpreadsheetApp.getActiveSpreadsheet();
      var sheet = ss.getSheetByName("PROFIL_ATLET") || ss.getSheetByName("PROFIL");
      if (!sheet) return { error: "Data atlet tidak ditemukan." };
      var data = sheet.getDataRange().getValues();
      if (data.length < 2) return { error: "Data atlet tidak ditemukan." };
      var idxP = getColumnIndex(data[0], ["NAMA_PANGGILAN", "PANGGILAN", "KEY"]);
      if (idxP === -1) idxP = 0;
      var idxS = idxStatusProfil_(data[0]);
      var rowIdx = -1;
      var nama = "";
      for (var i = 1; i < data.length; i++) {
        if (normalisasiNama(data[i][idxP]) === kunci) {
          if (idxS !== -1 && String(data[i][idxS] || "").trim().toUpperCase() !== "MENUNGGU") {
            return { error: "Atlet ini bukan pendaftar baru." };
          }
          rowIdx = i + 1;
          nama = String(data[i][idxP] || "").trim().toUpperCase();
          break;
        }
      }
      if (rowIdx === -1) return { error: "Pendaftar tidak ditemukan." };
      sheet.deleteRow(rowIdx);
      var userSheet = getUserAccountSheet();
      var uData = userSheet.getDataRange().getDisplayValues();
      var idxUser = getColumnIndex(uData[0] || [], ["USERNAME"]);
      if (idxUser === -1) idxUser = 0;
      for (var u = uData.length - 1; u >= 1; u--) {
        if (String(uData[u][idxUser] || "").trim().toUpperCase() === nama) {
          userSheet.deleteRow(u + 1);
        }
      }
      hapusCacheDaftarAtlet(nama);
      hapusCacheStatistikKlub_();
      return { success: "Pendaftar " + nama + " ditolak dan datanya dihapus." };
    } catch (err) {
      return { error: err.toString() };
    }
  });
}

// Internal: hapus semua baris di `sheet` yang nilai kolom
// `idxKolom`-nya cocok PERSIS (setelah normalisasi) dengan `kunci`
// atau `kunciLengkap`. Dihapus dari baris paling bawah ke atas
// supaya nomor baris tidak bergeser. Mengembalikan jumlah baris
// yang dihapus.
function hapusBarisCocokPersis(sheet, idxKolom, kunci, kunciLengkap) {
  var data = sheet.getDataRange().getDisplayValues();
  var dihapus = 0;
  for (var i = data.length - 1; i >= 1; i--) {
    var nilai = normalisasiNama(data[i][idxKolom]);
    if (nilai === kunci || (kunciLengkap && nilai === kunciLengkap)) {
      sheet.deleteRow(i + 1);
      dihapus++;
    }
  }
  return dihapus;
}

function hapusAtlet(token, atletKey) {
  var sesi;
  try {
    sesi = butuhPeran(token, ["pelatih"]);
  } catch (e) {
    return { error: e.message };
  }
  return denganLock(function() {
    try {
      var ss = SpreadsheetApp.getActiveSpreadsheet();
      var kunci = normalisasiNama(atletKey);
      if (!kunci) return { error: "Atlet tidak ditemukan." };
      var keyNama = String(atletKey || "").toUpperCase().trim();

      // 1. Cari dulu di PROFIL_ATLET (kolom NAMA_PANGGILAN).
      // Bila tidak ditemukan, JANGAN hapus apa pun.
      var sheetProfil = ss.getSheetByName("PROFIL_ATLET") || ss.getSheetByName("PROFIL");
      if (!sheetProfil) return { error: "Atlet tidak ditemukan." };
      var dataProfil = sheetProfil.getDataRange().getDisplayValues();
      if (dataProfil.length < 2) return { error: "Atlet tidak ditemukan." };
      var headersProfil = dataProfil[0];
      var idxPanggilan = getColumnIndex(headersProfil, ["NAMA_PANGGILAN", "PANGGILAN", "KEY"]);
      var idxLengkap = getColumnIndex(headersProfil, ["NAMA_LENGKAP", "NAMA LENGKAP", "NAMA SISWA", "NAMA"]);
      if (idxPanggilan === -1) idxPanggilan = 0;
      if (idxLengkap === -1) idxLengkap = 1;
      var namaLengkap = "";
      var ditemukan = false;
      for (var p = 1; p < dataProfil.length; p++) {
        if (normalisasiNama(dataProfil[p][idxPanggilan]) === kunci) {
          ditemukan = true;
          namaLengkap = String(dataProfil[p][idxLengkap] || "");
          break;
        }
      }
      if (!ditemukan) return { error: "Atlet tidak ditemukan." };
      // Nama lengkap dipakai sebagai kunci kedua di sheet lain:
      // beberapa sheet menyimpan nama lengkap, bukan panggilan.
      var kunciLengkap = normalisasiNama(namaLengkap);
      if (kunciLengkap === kunci) kunciLengkap = "";

      // 2. Hapus semua baris yang cocok PERSIS di tiap sheet,
      // dari baris paling bawah ke atas. Sheet yang tidak ada
      // dilewati tanpa error.
      var detail = { profil: 0, akunWali: 0, waktu: 0, presensi: 0, spp: 0, pendaftaran: 0 };

      detail.profil = hapusBarisCocokPersis(sheetProfil, idxPanggilan, kunci, "");

      var sheetAkun = getUserAccountSheet();
      var dataAkun = sheetAkun.getDataRange().getDisplayValues();
      if (dataAkun.length > 1) {
        var idxUser = getColumnIndex(dataAkun[0], ["USERNAME"]);
        if (idxUser === -1) idxUser = 0;
        detail.akunWali = hapusBarisCocokPersis(sheetAkun, idxUser, kunci, "");
      }

      var sheetWaktu = ss.getSheetByName("LOG_WAKTU") || ss.getSheetByName("DATABASE_ACS");
      if (sheetWaktu) {
        var dataWaktu = sheetWaktu.getDataRange().getDisplayValues();
        if (dataWaktu.length > 1) {
          var idxWNama = getColumnIndex(dataWaktu[0], ["NAMA_ATLET", "NAMA", "NAMA PANGGILAN", "ATLET"]);
          if (idxWNama === -1) idxWNama = 0;
          detail.waktu = hapusBarisCocokPersis(sheetWaktu, idxWNama, kunci, kunciLengkap);
        }
      }

      var sheetPresensi = ss.getSheetByName("PRESENSI_LATIHAN");
      if (sheetPresensi) {
        var dataPresensi = sheetPresensi.getDataRange().getDisplayValues();
        if (dataPresensi.length > 1) {
          var idxPNama = getColumnIndex(dataPresensi[0], ["NAMA_ATLET", "NAMA"]);
          if (idxPNama === -1) idxPNama = 2;
          detail.presensi = hapusBarisCocokPersis(sheetPresensi, idxPNama, kunci, kunciLengkap);
        }
      }

      var sheetSpp = ss.getSheetByName("PEMBAYARAN_SPP");
      if (sheetSpp) {
        var dataSpp = sheetSpp.getDataRange().getDisplayValues();
        if (dataSpp.length > 1) {
          var idxSppNama = getColumnIndex(dataSpp[0], ["NAMA PANGGILAN", "NAMA_PANGGILAN"]);
          if (idxSppNama === -1) idxSppNama = 1;
          detail.spp = hapusBarisCocokPersis(sheetSpp, idxSppNama, kunci, kunciLengkap);
        }
      }

      var sheetLomba = ss.getSheetByName("PENDAFTARAN_LOMBA");
      if (sheetLomba) {
        var dataLomba = sheetLomba.getDataRange().getDisplayValues();
        if (dataLomba.length > 1) {
          var idxLNama = getColumnIndex(dataLomba[0], ["NAMA_ATLET", "NAMA", "NAMA PANGGILAN"]);
          if (idxLNama === -1) idxLNama = 1;
          detail.pendaftaran = hapusBarisCocokPersis(sheetLomba, idxLNama, kunci, kunciLengkap);
        }
      }

      hapusCacheDaftarAtlet(keyNama);
      var total = detail.profil + detail.akunWali + detail.waktu + detail.presensi + detail.spp + detail.pendaftaran;
      return { success: "Atlet " + keyNama + " beserta " + total + " baris data terkait berhasil dihapus.", detail: detail };
    } catch (err) {
      return { error: err.toString() };
    }
  });
}

// ====================================================
// MODUL KALKULATOR PACING (Rumus Riegel)
// ====================================================

function hitungPacingTarget(token, pbDetik, jarakTarget) {
  var sesi;
  try {
    sesi = butuhPeran(token, ["pelatih", "wali"]);
  } catch (e) {
    return { error: e.message };
  }
  try {
    var pb = Number(pbDetik);
    var jarak = Number(jarakTarget);
    if (!(pb > 0)) return { error: "PB (detik) harus lebih dari 0." };
    if (!(jarak > 0)) return { error: "Jarak target harus lebih dari 0." };
    var total = pb * Math.pow(jarak / 50, 1.06);
    var pacing50 = total / (jarak / 50);
    return {
      totalDetik: Math.round(total * 100) / 100,
      totalWaktuStr: formatWaktuDetik(total),
      pacing50Detik: Math.round(pacing50 * 100) / 100,
      pacing50Str: formatWaktuDetik(pacing50)
    };
  } catch (err) {
    return { error: err.toString() };
  }
}

// ====================================================
// MIGRASI SATU KALI — dari password admin teks biasa (v11)
// ke hash SHA-256 (v12). Dijalankan SEKALI dari editor setelah
// deploy v12. TIDAK pernah mencatat/menampilkan nilai password.
// Prasyarat: Script Properties sudah berisi ADMIN_PASSWORD (teks
// biasa, dibuat oleh setupScriptProperties versi lama) dan
// ADMIN_USERNAME. Setelah berhasil, ADMIN_PASSWORD dihapus.
// ====================================================
function migrasiAdminKeHash() {
  var props = PropertiesService.getScriptProperties();
  var lama = props.getProperty("ADMIN_PASSWORD");
  var sudah = props.getProperty("ADMIN_PASSWORD_HASH");
  if (sudah) {
    Logger.log("Migrasi dilewati: ADMIN_PASSWORD_HASH sudah ada.");
    return "Sudah ada hash, migrasi dilewati.";
  }
  if (!lama) {
    Logger.log("Migrasi GAGAL: ADMIN_PASSWORD tidak ditemukan di Script Properties.");
    return "Gagal: ADMIN_PASSWORD tidak ditemukan.";
  }
  props.setProperty("ADMIN_PASSWORD_HASH", hitungHashSha256(String(lama)));
  props.deleteProperty("ADMIN_PASSWORD");
  Logger.log("Migrasi berhasil: ADMIN_PASSWORD_HASH dibuat, ADMIN_PASSWORD dihapus.");
  return "Migrasi berhasil.";
}

// Cek kesiapan v12 tanpa menampilkan nilai apa pun: hanya true/false.
function cekKesiapanV12() {
  var props = PropertiesService.getScriptProperties();
  var hasil = {
    adaAdminUsername: !!props.getProperty("ADMIN_USERNAME"),
    adaAdminHash: !!props.getProperty("ADMIN_PASSWORD_HASH"),
    adaAdminTeksLama: !!props.getProperty("ADMIN_PASSWORD"),
    adaFonnteToken: !!props.getProperty("FONNTE_TOKEN")
  };
  Logger.log(JSON.stringify(hasil));
  return hasil;
}

// ====================================================
// doPost — API JSON untuk frontend GitHub Pages (v13-pages)
// ====================================================
// Frontend di GitHub Pages memanggil backend lewat HTTP POST ke /exec
// dengan body JSON {fn, args} dan menerima {ok:true,result} atau
// {ok:false,error}. Hanya fungsi yang ada di FUNGSI_DIIZINKAN yang boleh
// dipanggil — yaitu tepat 63 fungsi yang dipakai frontend
// (62 fungsi sebelumnya + editEventLomba v13.8.6).
// (39 fungsi v13 + 9 fungsi pengingat SPP v13.1:
// getDaftarPengingatSpp, kirimPengingatSpp, kirimPengingatSppUji,
// getLogPengingatSpp,
// pasangTriggerPengingatSpp, hapusTriggerPengingatSpp,
// getStatusTriggerPengingatSpp, getPengaturanPengingatSpp,
// simpanPengaturanPengingatSpp). Fungsi trigger
// jalankanPengingatSppOtomatis TIDAK ada di map ini — ia dipanggil
// langsung oleh ScriptApp (time-based trigger), bukan lewat doPost.
// Helper internal (validasiToken, bolehAksesAtlet, dsb.) TIDAK diekspos.
// doGet dan semua fungsi lama di atas TIDAK diubah.
// ====================================================
var FUNGSI_DIIZINKAN = {
  ambilKunciWaktuAda: ambilKunciWaktuAda,
  batalPendaftaranLombaWali: batalPendaftaranLombaWali,
  daftarAtletBaruWali: daftarAtletBaruWali,
  editEventA3Header: editEventA3Header,
  editEventLomba: editEventLomba,
  getAthleteData: getAthleteData,
  getDaftarAtletWali: getDaftarAtletWali,
  getDaftarEventBukuAcara: getDaftarEventBukuAcara,
  getDaftarKonfirmasiBayarLombaCoach: getDaftarKonfirmasiBayarLombaCoach,
  getDaftarEventLomba: getDaftarEventLomba,
  getDaftarEventLombaDetail: getDaftarEventLombaDetail,
  getDaftarIzinLatihan: getDaftarIzinLatihan,
  getDaftarKonfirmasiSppCoach: getDaftarKonfirmasiSppCoach,
  getDaftarPengingatSpp: getDaftarPengingatSpp,
  getFotoAtletMap: getFotoAtletMap,
  getHistoriSppSpesifikAtlet: getHistoriSppSpesifikAtlet,
  getHistoryPresensiSpesifikAtlet: getHistoryPresensiSpesifikAtlet,
  getJadwalBukuAcara: getJadwalBukuAcara,
  getLogPengingatSpp: getLogPengingatSpp,
  getNamaAtletList: getNamaAtletList,
  getPendaftarBaru: getPendaftarBaru,
  getPendaftaranLombaWali: getPendaftaranLombaWali,
  getPengaturanPengingatSpp: getPengaturanPengingatSpp,
  getRekapBulananSppAdmin: getRekapBulananSppAdmin,
  getRekapMatriksSppAdmin: getRekapMatriksSppAdmin,
  getRekapPendaftaranLomba: getRekapPendaftaranLomba,
  getRekapPresensiAnalisis: getRekapPresensiAnalisis,
  getStatistikKlubWali: getStatistikKlubWali,
  getStatistikPresensiAtlet: getStatistikPresensiAtlet,
  getStatusTriggerPengingatSpp: getStatusTriggerPengingatSpp,
  hapusAtlet: hapusAtlet,
  hapusBukuAcara: hapusBukuAcara,
  hapusEventA3: hapusEventA3,
  hapusPendaftaranAtlet: hapusPendaftaranAtlet,
  hapusPresensi: hapusPresensi,
  hapusSpp: hapusSpp,
  hapusTriggerPengingatSpp: hapusTriggerPengingatSpp,
  hapusWaktuLatihan: hapusWaktuLatihan,
  hitungPacingTarget: hitungPacingTarget,
  kirimIzinLatihanWali: kirimIzinLatihanWali,
  kirimNotifikasiWaTagihanFonnte: kirimNotifikasiWaTagihanFonnte,
  kirimPengingatSpp: kirimPengingatSpp,
  kirimPengingatSppUji: kirimPengingatSppUji,
  pasangTriggerPengingatSpp: pasangTriggerPengingatSpp,
  prosesLogin: prosesLogin,
  prosesVerifikasiSppCoach: prosesVerifikasiSppCoach,
  prosesVerifikasiBayarLombaCoach: prosesVerifikasiBayarLombaCoach,
  resetPasswordWali: resetPasswordWali,
  setujuiPendaftarBaru: setujuiPendaftarBaru,
  simpanAnalisisBukuAcara: simpanAnalisisBukuAcara,
  simpanCatatanKarakter: simpanCatatanKarakter,
  simpanPendaftaranLomba: simpanPendaftaranLomba,
  simpanPendaftaranLombaWali: simpanPendaftaranLombaWali,
  simpanPengaturanPengingatSpp: simpanPengaturanPengingatSpp,
  simpanPresensiSatuAtlet: simpanPresensiSatuAtlet,
  simpanProfilAtlet: simpanProfilAtlet,
  simpanRegistrasiAtletBaru: simpanRegistrasiAtletBaru,
  simpanWaktuLatihan: simpanWaktuLatihan,
  simpanWaktuLatihanMasal: simpanWaktuLatihanMasal,
  submitKonfirmasiSppWali: submitKonfirmasiSppWali,
  submitKonfirmasiBayarLombaWali: submitKonfirmasiBayarLombaWali,
  tambahEventLomba: tambahEventLomba,
  tolakPendaftarBaru: tolakPendaftarBaru,
  ubahPendaftaranLombaPelatih: ubahPendaftaranLombaPelatih,
  ubahPendaftaranLombaWali: ubahPendaftaranLombaWali,
  ubahPassword: ubahPassword
};

function doPost(e) {
  var out = ContentService.createTextOutput().setMimeType(ContentService.MimeType.JSON);
  try {
    if (!e || !e.postData || !e.postData.contents) throw new Error("Body request kosong.");
    var req = JSON.parse(e.postData.contents);
    if (!req || typeof req.fn !== "string" || req.fn === "") throw new Error("Format request tidak valid.");
    var fn = req.fn;
    if (!Object.prototype.hasOwnProperty.call(FUNGSI_DIIZINKAN, fn)) throw new Error("Fungsi tidak dikenal: " + fn);
    var args = Array.isArray(req.args) ? req.args : [];
    var hasil = FUNGSI_DIIZINKAN[fn].apply(null, args);
    return out.setContent(JSON.stringify({ ok: true, result: hasil }));
  } catch (err) {
    return out.setContent(JSON.stringify({ ok: false, error: (err && err.message) ? err.message : String(err) }));
  }
}
