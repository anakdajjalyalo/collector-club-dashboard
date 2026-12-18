# Collector.club Dashboard (standalone)

Dashboard untuk **satu akun collector.club milikmu sendiri**: login email OTP manual,
sesi tersimpan terenkripsi di perangkatmu, lihat profil/wallet/arcade gifts,
ganti username custom, export snapshot. Tanpa dependency — cukup Node.js >= 18.

## Jalanin di Termux (Android)

```bash
pkg install nodejs unzip
unzip collector-club-dashboard.zip
cd collector-club-dashboard
node server.mjs
```

Buka `http://127.0.0.1:3000` di browser HP kamu.

## Jalanin di PC / VPS

```bash
node server.mjs
# buka http://127.0.0.1:3000
```

Port bisa diganti: `PORT=8080 node server.mjs`.
Secara bawaan server hanya mendengarkan `127.0.0.1` (perangkat ini saja).
Jangan expose ke internet publik tanpa HTTPS dan perlindungan tambahan —
dashboard ini memegang sesi login akunmu.

## Cara pakai

1. Ketik email akun collector.club kamu, pencet **Kirim OTP**.
2. Ambil kode OTP dari inbox email kamu, paste ke kolom OTP, pencet **Login & Simpan Sesi**.
3. Setelah itu sesi tersimpan terenkripsi di folder `data/` — buka lagi dashboardnya
   nggak perlu OTP lagi selama sesi collector.club masih berlaku.
4. Ganti username lewat panel **Ganti Username** (butuh sesi aktif).
5. **Putuskan Session** menghapus sesi tersimpan; **Hapus Snapshot** menghapus data ringkasan.

## Yang disimpan (folder `data/`)

- `snapshot.json` — profil, username, alamat wallet, ringkasan gifts, waktu cek terakhir.
- `session.enc.json` — sesi login terenkripsi AES-256-GCM.
- `.session-key` — kunci enkripsi lokal (jangan dishare; siapa pun yang punya folder
  `data/` utuh bisa memakai sesimu).

OTP tidak pernah disimpan. Token sesi tidak ditampilkan dan tidak ikut export.

## Catatan

- Satu dashboard = satu akun. Tiap orang jalanin salinannya sendiri dengan akunnya sendiri.
- Kalau sesi kedaluwarsa/ditolak collector.club, sesi tersimpan terhapus otomatis
  dan kamu diminta login OTP sekali lagi.
