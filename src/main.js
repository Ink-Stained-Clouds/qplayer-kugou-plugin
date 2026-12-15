"use strict";

// 酷狗音乐源插件。
// - 公开数据：songsearch / mobilecdn / m.kugou.com / krcs
// - 播放：gateway.kugou.com/v5/url（安卓 appid 1005 签名），登录后带 userid/token 获取完整音轨
// - 登录：login-user.kugou.com/v2/qrcode 网页扫码（appid 1001），状态 0=过期 1=等待 2=已扫 4=完成

var krc = require("./krc.js");

var UA_MOBILE = "Mozilla/5.0 (iPhone; CPU iPhone OS 13_2_3 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/13.0.3 Mobile/15E148 Safari/604.1";
var UA_PC = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36";
var UA_APP = "Android15-1070-11083-46-0-DiscoveryDRADProtocol-wifi";
var WEB_KEY = "NVPh5oo715z5DIWAeQlhMDsWXXQV4hwt";
var APP_SALT = "OIlwieks28dk2k092lksi2UIkp";
var APP_ID = "1005";
var APP_VER = "20489";
var PID_VER_SECRET = "57ae12eb6890223e355ccfcb74edf70d";
var QR_APPID = "1001";
var CRED_KEY = "session";
var DEVICE_KEY = "device";

function call(method, args) { return qplayer.call(method, args || {}); }

// ---------- 通用工具 ----------

function str(v) {
  if (v == null) return "";
  if (typeof v === "number") return String(Math.floor(v));
  return String(v).replace(/<[^>]*>/g, "").trim();
}
function num(v) {
  if (typeof v === "number") return Math.floor(v);
  var n = parseInt(String(v || "").trim(), 10);
  return isNaN(n) ? 0 : n;
}
function first() {
  for (var i = 0; i < arguments.length; i++) {
    var v = str(arguments[i]);
    if (v) return v;
  }
  return "";
}
function clean(v) { return str(v).replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&#039;/g, "'").replace(/&quot;/g, "\""); }
function secureUrl(v, size) {
  v = String(v || "").trim().replace("{size}", size || "400");
  if (!v) return "";
  if (v.indexOf("//") === 0) return "https:" + v;
  if (v.indexOf("http://") === 0) return "https://" + v.slice(7);
  return v;
}
function thumbUrl(v) { return secureUrl(v, "150"); }
function validHash(h) {
  h = String(h || "").toLowerCase();
  return /^[a-f0-9]{32}$/.test(h) && h !== "00000000000000000000000000000000";
}
function queryOf(p) {
  return Object.keys(p).map(function (k) { return encodeURIComponent(k) + "=" + encodeURIComponent(p[k]); }).join("&");
}
function md5(data) {
  return call("crypto.digest", { algorithm: "MD5", data: data, dataEncoding: "utf8", outputEncoding: "hex" });
}
function sortedPairs(p) {
  return Object.keys(p).map(function (k) { return k + "=" + p[k]; }).sort().join("");
}

function http(opts) {
  if (!opts.timeoutMs) opts.timeoutMs = 15000;
  return call("http.request", opts);
}
function getJson(url, ua, headers) {
  var h = { "User-Agent": ua || UA_MOBILE, "Referer": "https://m.kugou.com/" };
  Object.keys(headers || {}).forEach(function (k) { h[k] = headers[k]; });
  return http({ url: url, method: "GET", headers: h }).then(function (r) {
    if (r.status < 200 || r.status >= 300) throw new Error("HTTP " + r.status);
    return JSON.parse(r.body || "{}");
  });
}

// ---------- 设备与会话 ----------

function device() {
  return call("storage.get", { key: DEVICE_KEY }).then(function (v) {
    if (v && /^[a-f0-9]{32}$/.test(v)) return v;
    return call("crypto.random", { length: 16, outputEncoding: "hex" }).then(function (rnd) {
      return md5(rnd);
    }).then(function (mid) {
      return call("storage.put", { key: DEVICE_KEY, value: mid }).then(function () { return mid; });
    });
  }, function () { return "-"; });
}

function loadSession() {
  return call("credentials.get", { key: CRED_KEY }).then(function (v) {
    if (!v) return null;
    try {
      var s = JSON.parse(v);
      if (s && s.userid && s.userid !== "0" && s.token) return s;
    } catch (_) {}
    return null;
  }, function () { return null; });
}

// 安卓网关签名：md5(salt + 排序后的 k=v + body + salt)
function gateway(method, path, router, query, data, session) {
  return Promise.all([device(), session === undefined ? loadSession() : Promise.resolve(session)]).then(function (both) {
    var mid = both[0], s = both[1];
    var clienttime = String(Math.floor(Date.now() / 1000));
    var p = {
      dfid: "-", mid: mid, uuid: "-", appid: APP_ID, clientver: APP_VER, clienttime: clienttime,
      userid: s ? s.userid : "0", token: s ? s.token : ""
    };
    Object.keys(query || {}).forEach(function (k) { if (query[k] != null) p[k] = String(query[k]); });
    var body = data == null ? "" : JSON.stringify(data);
    return md5(APP_SALT + sortedPairs(p) + body + APP_SALT).then(function (sig) {
      p.signature = sig;
      var h = { "User-Agent": UA_APP, dfid: "-", mid: mid, clienttime: clienttime };
      if (router) h["x-router"] = router;
      if (data != null) h["Content-Type"] = "application/json";
      return http({ url: "https://gateway.kugou.com" + path + "?" + queryOf(p), method: method, headers: h, body: data == null ? undefined : body });
    }).then(function (r) {
      if (r.status < 200 || r.status >= 300) throw new Error("HTTP " + r.status);
      var j = JSON.parse(r.body || "{}");
      j._mid = mid;
      return j;
    });
  });
}

// ---------- 数据映射 ----------

function splitName(filename, artist, title) {
  artist = clean(artist); title = clean(title);
  if ((!title || !artist) && filename) {
    var parts = clean(filename).split(" - ");
    if (parts.length >= 2) {
      artist = artist || parts[0].trim();
      title = title || parts.slice(1).join(" - ").trim();
    } else if (!title) title = clean(filename);
  }
  return { artist: artist, title: title };
}
function artistsOf(name) {
  name = clean(name);
  if (!name) return [];
  return name.split(/[、,&\/]/).map(function (p) { p = p.trim(); return p ? { id: p, name: p } : null; }).filter(Boolean);
}
function artistsFrom(item, fallback) {
  var out = [];
  (item.Singers || item.singers || item.authors || item.singerinfo || []).forEach(function (s) {
    var n = clean(s.SingerName || s.name || s.singername || s.author_name);
    var id = str(s.SingerId || s.singerid || s.id || s.author_id);
    if (n) out.push({ id: id || n, name: n });
  });
  if (out.length) return out;
  var parts = artistsOf(fallback);
  var sid = str(item.SingerId || item.singerid || item.AuthorId || item.author_id);
  if (sid && parts.length && !/[^0-9]/.test(sid)) parts[0].id = sid;
  return parts;
}
function durMs(v) {
  var n = num(v);
  if (n <= 0) return 0;
  return n > 10000 ? n : n * 1000;
}
function songOf(item) {
  var trans = item.trans_param || {};
  var hash = "";
  var hs = [item.FileHash, item.hash, item.audio_info && item.audio_info.hash, item.HQFileHash, item.SQFileHash];
  for (var i = 0; i < hs.length; i++) if (validHash(hs[i])) { hash = String(hs[i]).toLowerCase(); break; }
  var names = splitName(item.FileName || item.filename || item.name, item.SingerName || item.singername || item.author_name, item.SongName || item.songname || item.songName);
  if (!hash || !names.title) return null;
  var img = item.Image || item.image || item.album_img || item.cover || trans.union_cover || "";
  var albumName = clean(item.AlbumName || item.album_name || item.remark || (item.albuminfo || {}).name);
  var albumId = str(item.AlbumID || item.album_id || item.albumid || (item.albuminfo || {}).id);
  var priv = num(item.Privilege != null ? item.Privilege : (item.privilege != null ? item.privilege : item.media_privilege));
  var song = {
    id: hash,
    title: names.title,
    durationMs: durMs(item.Duration || item.duration || item.timelen || item.timeLength),
    artworkUrl: secureUrl(img),
    artworkThumbUrl: thumbUrl(img),
    artists: artistsFrom(item, names.artist),
    playable: true,
    trial: priv === 10
  };
  if (albumName && albumId && albumId !== "0") song.album = { id: albumId, name: albumName };
  return song;
}
function playlistOf(item) {
  var id = str(item.specialid || item.global_collection_id);
  var name = clean(item.specialname);
  if (!id || !name) return null;
  return {
    id: id, name: name, description: str(item.intro),
    artworkUrl: secureUrl(item.imgurl), artworkThumbUrl: thumbUrl(item.imgurl),
    trackCount: num(item.songcount), playCount: num(item.playcount),
    owner: { id: "", name: str(item.username || item.nickname) }
  };
}

function pageArgs(args) {
  var limit = Math.max(1, Math.min(Number(args && args.limit || 20), 100));
  var cursor = String(args && args.cursor || "").trim();
  return { query: String(args && args.query || "").trim(), limit: limit, page: cursor ? Math.max(1, num(cursor)) : 1 };
}

// ---------- 搜索与详情 ----------

function searchSongs(args) {
  var p = pageArgs(args);
  if (!p.query) return { items: [], nextCursor: "" };
  return loadSession().then(function (s) {
    var url = "https://songsearch.kugou.com/song_search_v2?keyword=" + encodeURIComponent(p.query)
      + "&platform=WebFilter&format=json&page=" + p.page + "&pagesize=" + p.limit
      + "&userid=" + (s ? s.userid : "-1") + "&clientver=&tag=em&filter=2&iscorrection=1&privilege_filter=0";
    return getJson(url, UA_MOBILE);
  }).then(function (body) {
    var items = [];
    ((body.data || {}).lists || []).forEach(function (it) { var s = songOf(it); if (s) items.push(s); });
    var total = num((body.data || {}).total);
    var more = items.length > 0 && (total ? p.page * p.limit < total : items.length >= p.limit);
    return { items: items, nextCursor: more ? String(p.page + 1) : "" };
  });
}

function searchAlbums(args) {
  var p = pageArgs(args);
  if (!p.query) return { items: [], nextCursor: "" };
  return getJson("http://mobilecdn.kugou.com/api/v3/search/album?keyword=" + encodeURIComponent(p.query)
    + "&format=json&page=" + p.page + "&pagesize=" + p.limit).then(function (body) {
    var items = [];
    ((body.data || {}).info || []).forEach(function (it) {
      var id = str(it.albumid), name = clean(it.albumname);
      if (!id || !name) return;
      items.push({
        id: id, name: name, description: str(it.intro),
        artworkUrl: secureUrl(it.imgurl), artworkThumbUrl: thumbUrl(it.imgurl),
        trackCount: num(it.songcount), artists: artistsOf(it.singername)
      });
    });
    return { items: items, nextCursor: items.length >= p.limit ? String(p.page + 1) : "" };
  });
}

function playInfo(hash) {
  // m.kugou.com 的 HTTPS 会被对端重置，只能走 HTTP
  return getJson("http://m.kugou.com/app/i/getSongInfo.php?cmd=playInfo&hash=" + encodeURIComponent(hash), UA_MOBILE)
    .then(function (b) {
      if (!b || (!b.songName && !b.fileName)) throw new Error("playInfo 无数据");
      return b;
    });
}

function songDetails(args) {
  var ids = (args && args.ids || []).map(function (x) { return String(x).toLowerCase(); }).filter(validHash).slice(0, 100);
  var out = [];
  return ids.reduce(function (chain, hash) {
    return chain.then(function () {
      return playInfo(hash).then(function (b) {
        var s = songOf({
          hash: hash, songName: b.songName, filename: b.fileName, author_name: b.author_name || b.singerName,
          authors: b.authors, album_img: b.album_img || b.imgUrl, timeLength: b.timeLength,
          albumid: b.albumid, privilege: b.privilege
        });
        if (s) out.push(s);
      }, function () {});
    });
  }, Promise.resolve()).then(function () { return out; });
}

function albumDetails(args) {
  var id = str(args && args.id);
  if (!id) throw new Error("缺少专辑 ID");
  return Promise.all([
    getJson("http://mobilecdn.kugou.com/api/v3/album/info?albumid=" + encodeURIComponent(id) + "&version=9108&area_code=1"),
    getJson("http://mobilecdn.kugou.com/api/v3/album/song?albumid=" + encodeURIComponent(id) + "&page=1&pagesize=500&version=9108&area_code=1")
  ]).then(function (both) {
    var info = both[0].data || {};
    var songs = [];
    ((both[1].data || {}).info || []).forEach(function (it) {
      var s = songOf(it);
      if (!s) return;
      if (!s.album && info.albumname) s.album = { id: id, name: clean(info.albumname) };
      if (!s.artworkUrl && info.imgurl) { s.artworkUrl = secureUrl(info.imgurl); s.artworkThumbUrl = thumbUrl(info.imgurl); }
      songs.push(s);
    });
    var pub = Date.parse(String(info.publishtime || "").replace(" ", "T"));
    return {
      id: id, name: first(info.albumname, "专辑 " + id), description: str(info.intro),
      artworkUrl: secureUrl(info.imgurl), artworkThumbUrl: thumbUrl(info.imgurl),
      publishTimeMs: isNaN(pub) ? 0 : pub,
      trackCount: num(info.songcount) || songs.length,
      artists: artistsOf(info.singername), songs: songs
    };
  });
}

function playlistDetails(args) {
  var id = str(args && args.id);
  if (!id) throw new Error("缺少歌单 ID");
  if (id.indexOf("cloudlist:") === 0) return cloudPlaylistDetails(id.slice(10));
  return Promise.all([
    getJson("http://mobilecdn.kugou.com/api/v3/special/info?specialid=" + encodeURIComponent(id) + "&version=9108")
      .then(function (b) { return b.data || {}; }, function () { return {}; }),
    getJson("http://mobilecdn.kugou.com/api/v3/special/song?specialid=" + encodeURIComponent(id) + "&page=1&pagesize=500&version=9108&area_code=1")
  ]).then(function (both) {
    var info = both[0], songs = [];
    ((both[1].data || {}).info || []).forEach(function (it) { var s = songOf(it); if (s) songs.push(s); });
    return {
      id: id, name: first(info.specialname, "歌单 " + id), description: str(info.intro),
      artworkUrl: secureUrl(info.imgurl), artworkThumbUrl: thumbUrl(info.imgurl),
      trackCount: num(info.songcount) || songs.length, playCount: num(info.playcount),
      owner: { id: str(info.suid || info.userid), name: str(info.nickname || info.username) },
      songs: songs
    };
  });
}

function artistDetails(args) {
  var id = str(args && args.id);
  if (!id) throw new Error("缺少歌手 ID");
  if (!/^\d+$/.test(id)) {
    return searchSongs({ query: id, limit: 50 }).then(function (pg) {
      var songs = pg.items.filter(function (s) { return s.artists.some(function (a) { return a.name === id; }); });
      return { id: id, name: id, songs: songs, songCount: songs.length };
    });
  }
  return Promise.all([
    getJson("http://mobilecdn.kugou.com/api/v3/singer/info?singerid=" + encodeURIComponent(id) + "&version=9108")
      .then(function (b) { return b.data || {}; }, function () { return {}; }),
    getJson("http://mobilecdn.kugou.com/api/v3/singer/song?singerid=" + encodeURIComponent(id) + "&page=1&pagesize=100&version=9108")
      .then(function (b) { return (b.data || {}).info || []; }, function () { return []; }),
    getJson("http://mobilecdn.kugou.com/api/v3/singer/album?singerid=" + encodeURIComponent(id) + "&page=1&pagesize=100&version=9108")
      .then(function (b) { return (b.data || {}).info || []; }, function () { return []; })
  ]).then(function (r) {
    var info = r[0], songs = [], albums = [];
    r[1].forEach(function (it) { var s = songOf(it); if (s) songs.push(s); });
    r[2].forEach(function (it) {
      var aid = str(it.albumid), name = clean(it.albumname);
      if (aid && name) albums.push({ id: aid, name: name, artworkUrl: secureUrl(it.imgurl), artworkThumbUrl: thumbUrl(it.imgurl), trackCount: num(it.songcount) });
    });
    return {
      id: id, name: first(info.singername, id), description: str(info.intro),
      artworkUrl: secureUrl(info.imgurl), songCount: num(info.songcount) || songs.length,
      albumCount: num(info.albumcount) || albums.length, songs: songs, albums: albums
    };
  });
}

function home(args) {
  if (args && args.operation === "recommendSongs") {
    return getJson("http://mobilecdn.kugou.com/api/v3/rank/song?rankid=8888&page=1&pagesize=50&version=9108")
      .then(function (b) {
        var out = [];
        ((b.data || {}).info || []).forEach(function (it) { var s = songOf(it); if (s) out.push(s); });
        return out;
      }, function () { return []; });
  }
  var limit = Math.max(1, Math.min(Number(args && args.limit || 30), 100));
  return getJson("http://m.kugou.com/plist/index&json=true").then(function (b) {
    var pls = [];
    (((b.plist || {}).list || {}).info || []).forEach(function (it) { var p = playlistOf(it); if (p) pls.push(p); });
    return { songs: [], playlists: pls.slice(0, limit), sections: [] };
  });
}

// ---------- 播放地址 ----------

function mimeOf(ext) {
  ext = String(ext || "").toLowerCase();
  if (ext.indexOf("flac") >= 0) return "audio/flac";
  if (ext.indexOf("ogg") >= 0) return "audio/ogg";
  if (ext.indexOf("m4a") >= 0 || ext.indexOf("aac") >= 0) return "audio/mp4";
  return "audio/mpeg";
}

function v5Url(info, hash, quality, freePart, session) {
  return device().then(function (mid) {
    var uid = session ? session.userid : "0";
    return md5(hash + PID_VER_SECRET + APP_ID + mid + uid).then(function (key) {
      return gateway("GET", "/v5/url", "tracker.kugou.com", {
        album_id: str(info.albumid) || "0", area_code: "1", hash: hash, ssa_flag: "is_fromtrack",
        version: "11430", page_id: "151369488", quality: quality,
        album_audio_id: str(info.album_audio_id) || "0", behavior: "play", pid: "2", cmd: "26",
        pidversion: "3001", IsFreePart: freePart ? "1" : "0",
        ppage_id: "463467626,350369493,788954147", cdnBackup: "1", kcard: "0", module: "", key: key
      }, null, session);
    });
  }).then(function (b) {
    var urls = [].concat(b.url || [], b.backupUrl || []).filter(function (u) { return typeof u === "string" && u; });
    if (num(b.status) !== 1 || !urls.length) return null;
    return { url: secureUrl(urls[0]), ext: b.extName, trial: !!freePart };
  });
}

function wantedQualities(q) {
  q = String(q || "").toLowerCase();
  if (/lossless|flac|sq|hires|master/.test(q)) return ["flac", "320", "128"];
  if (/high|exhigh|320|hq/.test(q)) return ["320", "128"];
  return ["128"];
}

function resolveStream(args) {
  var hash = String(args && args.id || "").toLowerCase();
  if (!validHash(hash)) throw new Error("无效的歌曲 hash");
  return Promise.all([playInfo(hash).then(null, function () { return {}; }), loadSession()]).then(function (both) {
    var info = both[0], session = both[1];
    var qs = session ? wantedQualities(args.quality) : ["128"];
    function tryFull(i) {
      if (i >= qs.length) return null;
      return v5Url(info, hash, qs[i], false, session).then(function (r) { return r || tryFull(i + 1); }, function () { return tryFull(i + 1); });
    }
    return Promise.resolve(tryFull(0)).then(function (r) {
      if (r) return r;
      // playInfo 自带的免费地址
      if (info.url && typeof info.url === "string") return { url: secureUrl(info.url), ext: info.extName, trial: false };
      return v5Url(info, hash, "128", true, session).then(null, function () { return null; });
    }).then(function (r) {
      if (!r) throw new Error(session ? "该歌曲暂无播放权限（可能需要 VIP 或已下架）" : "暂无播放地址，登录后重试");
      return {
        url: r.url,
        headers: { "User-Agent": UA_PC },
        mimeType: mimeOf(r.ext || r.url),
        expiresAtMs: Date.now() + 10 * 60 * 1000,
        trial: r.trial,
        cacheable: !r.trial
      };
    });
  });
}

// ---------- 歌词 ----------

function lyrics(args) {
  var hash = String(args && args.id || "").toLowerCase();
  if (!validHash(hash)) return { assets: [] };
  var searchUrl = "https://krcs.kugou.com/search?ver=1&client=mobi&duration=0&hash=" + hash + "&album_audio_id=";
  return getJson(searchUrl).then(null, function () { return getJson(searchUrl); })
    .then(function (b) {
      var c = (b.candidates || [])[0];
      if (!c || !c.id || !c.accesskey) return { assets: [] };
      var q = "ver=1&id=" + encodeURIComponent(c.id) + "&accesskey=" + encodeURIComponent(c.accesskey) + "&fmt=krc&charset=utf8";
      var urls = ["https://krcs.kugou.com/download?" + q + "&client=pc", "https://lyrics.kugou.com/download?" + q + "&client=mobi"];
      function next(i) {
        if (i >= urls.length) return { assets: [] };
        return getJson(urls[i]).then(function (dl) {
          var assets = krc.assetsFromDownload(dl, c.adjust);
          return assets.length ? { assets: assets } : next(i + 1);
        }, function () { return next(i + 1); });
      }
      return next(0);
    }, function () { return { assets: [] }; });
}

// ---------- 账号 ----------

var CLOUD_ROUTER = "cloudlist.service.kugou.com";

function cloudLists(session, page, size) {
  return gateway("POST", "/v7/get_all_list", CLOUD_ROUTER, { plat: "1" }, {
    userid: num(session.userid), token: session.token, total_ver: 979, type: 2, page: page, pagesize: size
  }, session);
}

// 用服务端接口验证 userid/token，返回 true/false
function verifySession(session) {
  return cloudLists(session, 1, 1).then(function (b) {
    return num(b.status) === 1;
  }, function () { return false; });
}

function fetchProfile(session) {
  var base = {
    loggedIn: true, id: session.userid,
    displayName: first(session.nickname, "酷狗用户 " + session.userid),
    avatarUrl: secureUrl(session.pic), membershipTier: num(session.vip) > 0 ? 1 : 0, level: 0, signature: ""
  };
  var now = Math.floor(Date.now() / 1000);
  return md5(session.userid + "|" + session.token).then(function (usermd5) {
    return gateway("POST", "/v3/get_my_info", "usercenter.kugou.com", { plat: "1" }, {
      visit_time: now, usermd5: usermd5, show_imgs: 1, show_celeb_vip: 1, show_birthday: 1, show_ip: 1
    }, session);
  }).then(function (b) {
    var d = num(b.status) === 1 ? (b.data || {}) : {};
    if (d.nickname) base.displayName = clean(d.nickname);
    if (d.pic) base.avatarUrl = secureUrl(d.pic);
    if (d.descri) base.signature = str(d.descri).slice(0, 500);
    if (num(d.p_grade) > 0) base.level = Math.min(num(d.p_grade), 100000);
    if (num(d.vip_type) > 0 || num(d.su_vip_y_endtime) > 0) base.membershipTier = 1;
    return base;
  }, function () { return base; });
}

function account() {
  return loadSession().then(function (s) {
    if (!s) return { loggedIn: false };
    return fetchProfile(s);
  });
}

function songOfCloud(it) {
  var s = songOf({
    hash: it.hash, filename: String(it.name || it.filename || "").replace(/\.(mp3|flac|ogg|m4a|aac|wav)$/i, ""),
    singerinfo: it.singerinfo, timelen: it.timelen, cover: it.cover || (it.trans_param || {}).union_cover,
    albuminfo: it.albuminfo, media_privilege: it.media_privilege
  });
  return s;
}

function userPlaylists(args) {
  var limit = Math.max(1, Math.min(Number(args && args.limit || 50), 500));
  return loadSession().then(function (session) {
    if (!session) return [];
    var out = [];
    function load(page) {
      return cloudLists(session, page, 30).then(function (b) {
        if (num(b.status) !== 1) throw new Error("获取歌单失败（错误码 " + (b.error_code || b.errcode) + "），请重新登录");
        var info = (b.data || {}).info || [];
        info.forEach(function (it) {
          if (out.length >= limit) return;
          var lid = str(it.listid), name = clean(it.name || it.specialname);
          if (!lid || lid === "0" || !name) return;
          var cover = it.pic || it.imgurl || "";
          var owned = str(it.list_create_userid) === String(session.userid);
          out.push({
            id: "cloudlist:" + lid, name: name, description: str(it.intro),
            artworkUrl: secureUrl(cover), artworkThumbUrl: thumbUrl(cover),
            trackCount: num(it.count),
            owner: { id: str(it.list_create_userid), name: str(it.list_create_username) },
            owned: owned, subscribed: !owned, mutable: false, deletable: false
          });
        });
        if (info.length < 30 || out.length >= limit || page >= 20) return out;
        return load(page + 1);
      });
    }
    return load(1);
  });
}

function cloudPlaylistDetails(listId) {
  return loadSession().then(function (session) {
    if (!session) throw new Error("请先登录后查看个人歌单");
    var songs = [];
    var meta = null;
    function files(page) {
      return gateway("POST", "/v4/get_list_all_file", CLOUD_ROUTER, null, {
        listid: num(listId), userid: num(session.userid), area_code: 1, show_relate_goods: 0,
        pagesize: 300, allplatform: 1, show_cover: 1, type: 0, token: session.token, page: page
      }, session).then(function (b) {
        if (num(b.status) !== 1) throw new Error("获取歌单内容失败（" + (b.error_code || "") + "）");
        var d = b.data || {};
        (d.info || []).forEach(function (it) { var s = songOfCloud(it); if (s && songs.length < 5000) songs.push(s); });
        if ((d.info || []).length >= 300 && songs.length < num(d.count) && page < 20) return files(page + 1);
      });
    }
    function findMeta(page) {
      return cloudLists(session, page, 30).then(function (b) {
        var info = (b.data || {}).info || [];
        info.forEach(function (it) { if (str(it.listid) === listId) meta = it; });
        if (!meta && info.length >= 30 && page < 10) return findMeta(page + 1);
      }, function () {});
    }
    return Promise.all([files(1), findMeta(1)]).then(function () {
      var m = meta || {};
      var cover = m.pic || m.imgurl || (songs[0] && songs[0].artworkUrl) || "";
      var owned = str(m.list_create_userid) === String(session.userid);
      return {
        id: "cloudlist:" + listId, name: first(m.name, "歌单 " + listId), description: str(m.intro),
        artworkUrl: secureUrl(cover), artworkThumbUrl: thumbUrl(cover),
        trackCount: num(m.count) || songs.length,
        owner: { id: str(m.list_create_userid), name: str(m.list_create_username) },
        owned: owned, subscribed: !!meta && !owned, mutable: false, deletable: false, songs: songs
      };
    });
  });
}

// ---------- 登录 ----------

function webSigned(url, extra) {
  var p = { dfid: "-", mid: "-", uuid: "-", appid: QR_APPID, clientver: "20000", clienttime: String(Math.floor(Date.now() / 1000)) };
  Object.keys(extra).forEach(function (k) { p[k] = extra[k]; });
  return md5(WEB_KEY + sortedPairs(p) + WEB_KEY).then(function (sig) {
    p.signature = sig;
    return http({ url: url + "?" + queryOf(p), method: "GET", headers: { "User-Agent": UA_PC, "Referer": "https://www.kugou.com/" } });
  }).then(function (r) {
    if (r.status < 200 || r.status >= 300) throw new Error("HTTP " + r.status);
    return JSON.parse(r.body || "{}");
  });
}

function qrBegin() {
  return webSigned("https://login-user.kugou.com/v2/qrcode", {
    type: "1", plat: "4", srcappid: "2919",
    qrcode_txt: "https://h5.kugou.com/apps/loginQRCode/html/index.html?appid=" + QR_APPID + "&"
  }).then(function (b) {
    var key = str((b.data || {}).qrcode);
    if (!key) throw new Error("未能获取登录二维码（" + (b.error_code || "") + "）");
    return {
      id: key, methodId: "qr", status: "waiting", message: "请使用酷狗音乐 App 扫码",
      qrContent: "https://h5.kugou.com/apps/loginQRCode/html/index.html?qrcode=" + key,
      expiresAtMs: Date.now() + 3 * 60 * 1000
    };
  });
}

function saveSession(session) {
  return call("credentials.put", { key: CRED_KEY, value: JSON.stringify(session) });
}

// 将 get_userinfo_qrcode 的 data 映射为 Challenge。导出供测试。
function qrStatus(key, d) {
  var st = num(d && d.status);
  if (st === 1) return { id: key, methodId: "qr", status: "waiting", message: "等待扫码" };
  if (st === 2 || st === 3) return { id: key, methodId: "qr", status: "scanned", message: "已扫码，请在手机上确认" };
  if (st === 0) return { id: key, methodId: "qr", status: "expired", message: "二维码已过期" };
  if (st !== 4) return { id: key, methodId: "qr", status: "waiting", message: "等待扫码" };
  var token = str(d.token), uid = str(d.userid);
  if (!token || !uid || uid === "0") return { id: key, methodId: "qr", status: "failed", message: "登录成功但未返回 token" };
  return null;
}

function qrPoll(key) {
  return webSigned("https://login-user.kugou.com/v2/get_userinfo_qrcode", {
    plat: "4", srcappid: "2919", qrcode: key
  }).then(function (b) {
    var d = b.data || {};
    var mapped = qrStatus(key, d);
    if (mapped) return mapped;
    var session = { userid: str(d.userid), token: str(d.token), nickname: clean(d.nickname), pic: str(d.pic), vip: num(d.vip_type) };
    return saveSession(session).then(function () { return fetchProfile(session); }).then(function (acc) {
      return { id: key, methodId: "qr", status: "success", message: "登录成功", account: acc };
    });
  }, function (e) {
    // 临时网络错误保持等待，由宿主继续轮询
    return { id: key, methodId: "qr", status: "waiting", message: "网络异常，重试中" };
  });
}

function parseCredential(raw) {
  raw = String(raw || "").trim();
  var kv = {};
  if (raw.charAt(0) === "{") {
    try { kv = JSON.parse(raw) || {}; } catch (_) { kv = {}; }
  } else {
    raw.split(/[;\n&]/).forEach(function (part) {
      var at = part.indexOf("=");
      if (at <= 0) return;
      var k = part.slice(0, at).trim(), v = part.slice(at + 1).trim();
      try { v = decodeURIComponent(v); } catch (_) {}
      kv[k] = v;
    });
    // 网页 Cookie: KuGoo=KugooID=123&t=abc&...
    if (kv.KuGoo && !kv.KugooID) {
      String(kv.KuGoo).split("&").forEach(function (p) {
        var at = p.indexOf("=");
        if (at > 0) kv[p.slice(0, at)] = p.slice(at + 1);
      });
    }
  }
  return { userid: first(kv.userid, kv.KugooID, kv.user_id), token: first(kv.token, kv.t) };
}

function submitCredential(raw) {
  var s = parseCredential(raw);
  if (!/^\d+$/.test(s.userid) || s.userid === "0" || !s.token) {
    return Promise.resolve({ methodId: "token", status: "failed", message: "未找到有效的 userid 与 token" });
  }
  return verifySession(s).then(function (ok) {
    if (!ok) return { methodId: "token", status: "failed", message: "token 无效或已过期" };
    return saveSession(s).then(function () { return fetchProfile(s); }).then(function (acc) {
      if (acc.displayName) s.nickname = acc.displayName;
      return saveSession(s).then(function () {
        return { methodId: "token", status: "success", message: "登录成功", account: acc };
      });
    });
  });
}

function login(args) {
  var op = args && args.operation;
  if (op === "methods") {
    return [{
      id: "qr", type: "qr", label: "扫码登录",
      instructions: "打开酷狗音乐 App，点击右上角扫一扫，扫码后在手机上确认登录。"
    }, {
      id: "token", type: "credential", label: "Token 登录",
      instructions: "粘贴 userid 与 token，例如 userid=123456;token=xxxx，也可粘贴 www.kugou.com 的 Cookie（含 KuGoo=KugooID=…&t=…）。",
      credentialLabel: "userid=…;token=…"
    }];
  }
  if (op === "begin") {
    if (args.methodId !== "qr") throw new Error("该登录方式无需创建挑战");
    return qrBegin();
  }
  if (op === "poll") {
    var key = str(args.challengeId);
    if (!key) throw new Error("缺少挑战 ID");
    return qrPoll(key);
  }
  if (op === "submit") return submitCredential(args.credential);
  if (op === "logout") {
    return call("credentials.delete", { key: CRED_KEY }).then(function () { return true; }, function () { return true; });
  }
  throw new Error("未知登录操作 " + op);
}

module.exports = {
  handlers: {
    searchSongs: searchSongs,
    searchAlbums: searchAlbums,
    songDetails: songDetails,
    albumDetails: albumDetails,
    playlistDetails: playlistDetails,
    artistDetails: artistDetails,
    home: home,
    userPlaylists: userPlaylists,
    resolveStream: resolveStream,
    lyrics: lyrics,
    account: account,
    login: login
  },
  _test: { qrStatus: qrStatus, parseCredential: parseCredential }
};
