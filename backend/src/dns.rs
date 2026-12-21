//! Opt-in IPv4 LAN DNS. No edits to Keenetic, Xray or Mihomo configuration.
use axum::Json;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    collections::HashMap,
    net::Ipv4Addr,
    sync::{Arc, LazyLock},
    time::{Duration, Instant},
};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::{TcpListener, TcpStream, UdpSocket},
    sync::{Mutex, Semaphore},
    time::timeout,
};
use tokio_rustls::{
    TlsConnector,
    rustls::{ClientConfig, RootCertStore, pki_types::ServerName},
};
const FILE: &str = "/opt/etc/xkeen/lan-dns.json";
const PORT: u16 = 10553;
const LAN: &str = "br0";
const PROBE: &[u8] = b"\x11\x33\x01\x00\x00\x01\x00\x00\x00\x00\x00\x00\x07example\x03org\x00\x00\x01\x00\x01";
type R<T> = Result<T, String>;
#[derive(Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Settings {
    protected_dns: bool,
    provider: String,
    custom_url: String,
    prevent_leak: bool,
    split_ru_dns: bool,
    ru_dns: String,
}
fn system() -> Vec<Ipv4Addr> {
    std::fs::read_to_string("/etc/resolv.conf")
        .unwrap_or_default()
        .lines()
        .filter_map(|line| {
            let mut w = line.split_whitespace();
            if w.next()? != "nameserver" {
                return None;
            }
            w.next()?.parse().ok()
        })
        .collect()
}
fn default_config() -> Settings {
    Settings {
        protected_dns: false,
        provider: "cloudflare".into(),
        custom_url: String::new(),
        prevent_leak: false,
        split_ru_dns: false,
        ru_dns: "77.88.8.8".into(),
    }
}
fn read() -> R<Settings> {
    match std::fs::read(FILE) {
        Ok(bytes) => serde_json::from_slice(&bytes).map_err(|e| e.to_string()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(default_config()),
        Err(e) => Err(e.to_string()),
    }
}
impl Settings {
    fn enabled(&self) -> bool {
        self.protected_dns || self.prevent_leak || self.split_ru_dns
    }
    fn endpoint(&self) -> R<reqwest::Url> {
        let url = match self.provider.as_str() {
            "cloudflare" => "https://1.1.1.1/dns-query",
            "google" => "https://dns.google/dns-query",
            "quad9" => "https://dns.quad9.net/dns-query",
            "adguard" => "https://dns.adguard-dns.com/dns-query",
            "custom" => self.custom_url.trim(),
            _ => return Err("Неизвестный DNS".into()),
        };
        let u = reqwest::Url::parse(url).map_err(|_| "Неверный URL DNS")?;
        if url.len() > 1024
            || !matches!(u.scheme(), "https" | "tls")
            || u.host_str().is_none()
            || !u.username().is_empty()
            || u.password().is_some()
            || u.fragment().is_some()
            || u.port() == Some(0)
            || (u.scheme() == "tls" && (!matches!(u.path(), "" | "/") || u.query().is_some()))
        {
            return Err("Проверьте адрес DoH или DoT".into());
        }
        Ok(u)
    }
    fn validate(&self) -> R<()> {
        if self.protected_dns {
            self.endpoint()?;
        }
        if self.split_ru_dns {
            let addr = self.ru_dns.parse::<Ipv4Addr>().map_err(|_| "Неверный IPv4")?;
            if addr.is_unspecified() || addr.is_multicast() || addr.is_broadcast() || addr.is_loopback() {
                return Err("Неверный DNS для РФ".into());
            }
        }
        Ok(())
    }
}
fn question(q: &[u8]) -> Option<(usize, bool)> {
    if q.len() < 17 || q[2] & 0xF8 != 0 || q[4..6] != [0, 1] {
        return None;
    }
    let mut i = 12;
    let mut ru = false;
    loop {
        let n = *q.get(i)? as usize;
        i += 1;
        if n == 0 {
            break;
        }
        if n > 63 || i + n > 267 {
            return None;
        }
        let label = q.get(i..i + n)?;
        ru = [b"ru".as_slice(), b"su", b"xn--p1ai"]
            .iter()
            .any(|t| label.eq_ignore_ascii_case(t));
        i += n;
    }
    (q.len() >= i + 4).then_some((i + 4, ru))
}
fn valid_reply(q: &[u8], r: &[u8], end: usize) -> bool {
    r.len() >= end
        && r[..2] == q[..2]
        && r[2] & 128 != 0
        && r[4..6] == [0, 1]
        && r[12..end].eq_ignore_ascii_case(&q[12..end])
}
async fn framed<S: tokio::io::AsyncRead + tokio::io::AsyncWrite + Unpin>(
    mut conn: S, q: &[u8],
) -> std::io::Result<Vec<u8>> {
    conn.write_u16(q.len() as u16).await?;
    conn.write_all(q).await?;
    conn.flush().await?;
    let mut data = vec![0; conn.read_u16().await? as usize];
    conn.read_exact(&mut data).await?;
    Ok(data)
}
static HTTP: LazyLock<reqwest::Client> = LazyLock::new(|| {
    reqwest::Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .unwrap()
});
static TLS: LazyLock<TlsConnector> = LazyLock::new(|| {
    TlsConnector::from(Arc::new(
        ClientConfig::builder()
            .with_root_certificates(RootCertStore::from_iter(webpki_roots::TLS_SERVER_ROOTS.iter().cloned()))
            .with_no_client_auth(),
    ))
});
async fn upstream(s: &Settings, q: &[u8], ru: bool) -> R<Vec<u8>> {
    let io = |e: std::io::Error| e.to_string();
    if !s.protected_dns || (ru && s.split_ru_dns) {
        let ip = if ru && s.split_ru_dns {
            s.ru_dns.parse().map_err(|_| "IPv4")?
        } else {
            system().first().copied().ok_or("Нет DNS IPv4 в resolv.conf")?
        };
        let socket = UdpSocket::bind("0.0.0.0:0").await.map_err(io)?;
        socket.connect((ip, 53)).await.map_err(io)?;
        socket.send(q).await.map_err(io)?;
        let mut buf = vec![0; 65535];
        let n = socket.recv(&mut buf).await.map_err(io)?;
        buf.truncate(n);
        if n > 2 && buf[2] & 2 != 0 {
            return framed(TcpStream::connect((ip, 53)).await.map_err(io)?, q)
                .await
                .map_err(io);
        }
        return Ok(buf);
    }
    let u = s.endpoint()?;
    if u.scheme() == "tls" {
        let host = u.host_str().ok_or("Нет имени DoT")?;
        let name = ServerName::try_from(host.to_owned()).map_err(|_| "Неверное имя DoT")?;
        let tcp = TcpStream::connect((host, u.port().unwrap_or(853))).await.map_err(io)?;
        return framed(TLS.connect(name, tcp).await.map_err(io)?, q).await.map_err(io);
    }
    let mut res = HTTP
        .post(u)
        .header("content-type", "application/dns-message")
        .header("accept", "application/dns-message")
        .body(q.to_vec())
        .send()
        .await
        .map_err(|_| "Ошибка соединения DoH")?;
    if !res.status().is_success() {
        return Err(format!("DoH: HTTP {}", res.status()));
    }
    let mut data = Vec::new();
    while let Some(chunk) = res.chunk().await.map_err(|_| "Ошибка чтения DoH")? {
        if data.len() + chunk.len() > 65535 {
            return Err("Слишком большой ответ DNS".into());
        }
        data.extend_from_slice(&chunk);
    }
    Ok(data)
}
async fn lookup(s: &Settings, q: &[u8]) -> R<Vec<u8>> {
    let (end, ru) = question(q).ok_or("Неверный запрос DNS")?;
    let r = timeout(Duration::from_secs(5), upstream(s, q, ru))
        .await
        .map_err(|_| "Таймаут DNS")??;
    if !valid_reply(q, &r, end) {
        return Err("Неверный ответ DNS".into());
    }
    Ok(r)
}
async fn probe(s: &Settings) -> R<Value> {
    s.validate()?;
    let t = Instant::now();
    let r = lookup(s, PROBE).await?;
    if r[3] & 15 != 0 || r[6..8] == [0, 0] {
        return Err(format!("DNS: код {}, нет ответа", r[3] & 15));
    }
    Ok(json!({"success":true,"ms":t.elapsed().as_millis(),"answers":u16::from_be_bytes([r[6],r[7]])}))
}
fn fail(e: String) -> Json<Value> {
    Json(json!({"success":false,"error":e}))
}
pub async fn check(Json(s): Json<Settings>) -> Json<Value> {
    probe(&s).await.map(Json).unwrap_or_else(fail)
}
// Only cache simple one-answer A/AAAA replies with a single TTL and no EDNS.
type Cache = HashMap<Vec<u8>, (Vec<u8>, Instant, usize, u32)>;
#[derive(Clone)]
struct Resolver {
    settings: Settings,
    cache: Arc<Mutex<Cache>>,
}
fn lifetime(q: &[u8], r: &[u8]) -> Option<(usize, u32)> {
    let (end, _) = question(q)?;
    if q.len() != end
        || r.len() < end + 12
        || r[2] & 2 != 0
        || r[3] & 15 != 0
        || r[6..12] != [0, 1, 0, 0, 0, 0]
        || r[end..end + 2] != [192, 12]
        || r[end + 2..end + 6] != q[end - 4..end]
        || !matches!(&q[end - 4..end], [0, 1, 0, 1] | [0, 28, 0, 1])
    {
        return None;
    }
    let at = end + 6;
    let ttl = u32::from_be_bytes(r[at..at + 4].try_into().ok()?).min(300);
    (ttl > 0).then_some((at, ttl))
}
impl Resolver {
    fn new(s: Settings) -> Self {
        Self {
            settings: s,
            cache: Default::default(),
        }
    }
    async fn answer(&self, q: &[u8]) -> Option<Vec<u8>> {
        let (end, _) = question(q)?;
        let key = &q[2..];
        if let Some((value, t, at, ttl)) = self.cache.lock().await.get(key) {
            let age = t.elapsed().as_secs();
            if age < *ttl as u64 {
                let mut r = value.clone();
                r[..2].copy_from_slice(&q[..2]);
                r[*at..*at + 4].copy_from_slice(&(ttl - age as u32).to_be_bytes());
                return Some(r);
            }
        }
        let Ok(r) = lookup(&self.settings, q).await else {
            let mut fail = q[..end].to_vec();
            fail[2] |= 128;
            fail[3] = 0x82;
            fail[6..12].fill(0);
            return Some(fail);
        };
        if r.len() <= 512
            && let Some((at, ttl)) = lifetime(q, &r)
        {
            let mut map = self.cache.lock().await;
            if map.len() >= 512 {
                map.clear()
            }
            map.insert(key.to_vec(), (r.clone(), Instant::now(), at, ttl));
        }
        Some(r)
    }
}
pub async fn flush() -> Json<Value> {
    let mut guard = STATE.lock().await;
    if let Some(s) = guard.as_mut() {
        s.proxy = Resolver::new(s.proxy.settings.clone());
        Json(json!({"success":true}))
    } else {
        fail("Обработчик DNS не активен".into())
    }
}
struct Live {
    proxy: Resolver,
    expires: i64,
    workers: Vec<tokio::task::JoinHandle<()>>,
}
impl Drop for Live {
    fn drop(&mut self) {
        for job in &self.workers {
            job.abort()
        }
    }
}
static STATE: Mutex<Option<Live>> = Mutex::const_new(None);
fn listen(ty: socket2::Type) -> std::io::Result<socket2::Socket> {
    let sock = socket2::Socket::new(socket2::Domain::IPV4, ty, None)?;
    sock.bind_device(Some(LAN.as_bytes()))?;
    sock.set_nonblocking(true)?;
    sock.bind(&std::net::SocketAddr::from(([0, 0, 0, 0], PORT)).into())?;
    Ok(sock)
}
async fn current() -> Option<Resolver> {
    STATE.lock().await.as_ref().map(|s| s.proxy.clone())
}
fn workers() -> std::io::Result<Vec<tokio::task::JoinHandle<()>>> {
    let sock = listen(socket2::Type::STREAM)?;
    sock.listen(32)?;
    let tcp = TcpListener::from_std(sock.into())?;
    let udp = Arc::new(UdpSocket::from_std(listen(socket2::Type::DGRAM)?.into())?);
    let slots = Arc::new(Semaphore::new(64));
    let udp_slots = slots.clone();
    let u = tokio::spawn(async move {
        let mut buf = [0; 4097];
        while let Ok((n, peer)) = udp.recv_from(&mut buf).await {
            if n > 4096 {
                continue;
            }
            let Ok(permit) = udp_slots.clone().try_acquire_owned() else {
                continue;
            };
            let q = buf[..n].to_vec();
            let socket = udp.clone();
            tokio::spawn(async move {
                let _slot = permit;
                if let Some(proxy) = current().await
                    && let Some(mut r) = proxy.answer(&q).await
                {
                    let end = question(&q).unwrap().0;
                    let max = if q.len() >= end + 5 && q[end..end + 3] == [0, 0, 41] {
                        u16::from_be_bytes([q[end + 3], q[end + 4]]).clamp(512, 4096) as usize
                    } else {
                        512
                    };
                    if r.len() > max {
                        r.truncate(end);
                        r[2] |= 2;
                        r[6..12].fill(0)
                    }
                    let _ = socket.send_to(&r, peer).await;
                }
            });
        }
    });
    let t = tokio::spawn(async move {
        while let Ok((mut stream, _)) = tcp.accept().await {
            let Ok(permit) = slots.clone().try_acquire_owned() else {
                continue;
            };
            tokio::spawn(async move {
                let _slot = permit;
                let _ = timeout(Duration::from_secs(15), async {
                    loop {
                        let n = stream.read_u16().await? as usize;
                        if n > 4096 {
                            break;
                        }
                        let mut q = vec![0; n];
                        stream.read_exact(&mut q).await?;
                        let Some(proxy) = current().await else { break };
                        let Some(r) = proxy.answer(&q).await else { break };
                        stream.write_u16(r.len() as u16).await?;
                        stream.write_all(&r).await?;
                    }
                    Ok::<_, std::io::Error>(())
                })
                .await;
            });
        }
    });
    Ok(vec![u, t])
}
// Time-limited rules fail open on process exit. Never flush shared chains.
fn args(proto: &str, all: bool, until: i64) -> Vec<String> {
    let mut a = vec!["-i", LAN, "-p", proto, "--dport", "53"];
    if !all {
        a.extend(["-m", "addrtype", "--dst-type", "LOCAL"])
    }
    let date = chrono::DateTime::from_timestamp(until, 0)
        .unwrap()
        .format("%Y-%m-%dT%H:%M:%S")
        .to_string();
    a.extend([
        "-m",
        "time",
        "--datestop",
        &date,
        "-m",
        "comment",
        "--comment",
        "xkeen-ui-lan-dns",
        "-j",
        "REDIRECT",
        "--to-ports",
        "10553",
    ]);
    a.into_iter().map(str::to_owned).collect()
}
async fn rule(op: &str, p: &str, s: &Settings, until: i64) -> R<()> {
    let output = timeout(
        Duration::from_secs(4),
        tokio::process::Command::new("iptables")
            .kill_on_drop(true)
            .args(["-w", "2", "-t", "nat", op, "PREROUTING"])
            .args(args(p, s.prevent_leak, until))
            .output(),
    )
    .await
    .map_err(|_| "Таймаут iptables")?
    .map_err(|e| e.to_string())?;
    if !output.status.success() {
        return Err(format!("iptables: {}", String::from_utf8_lossy(&output.stderr).trim()));
    }
    Ok(())
}
async fn remove(s: &Settings, time: i64) {
    for proto in ["udp", "tcp"] {
        let _ = rule("-D", proto, s, time).await;
    }
}
async fn install(s: &Settings) -> R<i64> {
    let until = chrono::Utc::now().timestamp() + 90;
    rule("-I", "udp", s, until).await?;
    if let Err(e) = rule("-I", "tcp", s, until).await {
        remove(s, until).await;
        return Err(e);
    }
    for proto in ["udp", "tcp"] {
        if let Err(e) = rule("-C", proto, s, until).await {
            remove(s, until).await;
            return Err(e);
        }
    }
    Ok(until)
}
static CHANGE: Mutex<()> = Mutex::const_new(());
async fn activate(s: Settings, save: bool) -> R<()> {
    s.validate()?;
    if save && s.enabled() {
        probe(&s).await?;
        if s.split_ru_dns {
            let mut ru = PROBE[..20].to_vec();
            ru.extend_from_slice(b"\x02ru\0\0\x01\0\x01");
            let r = lookup(&s, &ru).await?;
            if !matches!(r[3] & 15, 0 | 3) {
                return Err("Прямой DNS для РФ вернул ошибку".into());
            }
        }
    }
    let mut next = None;
    if s.enabled() {
        let spawn = STATE
            .lock()
            .await
            .as_ref()
            .is_none_or(|x| x.workers.iter().any(|h| h.is_finished()));
        if spawn {
            STATE.lock().await.take();
            next = Some(Live {
                proxy: Resolver::new(s.clone()),
                expires: 0,
                workers: workers().map_err(|e| format!("DNS {LAN}:{PORT}: {e}"))?,
            });
        }
    }
    let until = if s.enabled() { install(&s).await? } else { 0 };
    if save && let Err(e) = crate::autoswitch::atomic(FILE, &serde_json::to_vec(&s).unwrap()) {
        if until != 0 {
            remove(&s, until).await
        }
        return Err(e);
    }
    let mut state = STATE.lock().await;
    let old = state.as_ref().map(|x| (x.proxy.settings.clone(), x.expires));
    if !s.enabled() {
        state.take();
    } else {
        if let Some(worker) = next {
            *state = Some(worker)
        }
        let v = state.as_mut().unwrap();
        v.expires = until;
        if save || v.proxy.settings != s {
            v.proxy = Resolver::new(s.clone())
        }
    }
    drop(state);
    if let Some((prev, t)) = old {
        remove(&prev, t).await
    }
    Ok(())
}
pub async fn get() -> Json<Value> {
    let _guard = CHANGE.lock().await;
    let s = match read() {
        Ok(s) => s,
        Err(e) => return fail(e),
    };
    let expires = STATE
        .lock()
        .await
        .as_ref()
        .filter(|x| x.expires > chrono::Utc::now().timestamp() && x.workers.iter().all(|h| !h.is_finished()))
        .map(|x| x.expires);
    let active = if let Some(t) = expires {
        rule("-C", "udp", &s, t).await.is_ok() && rule("-C", "tcp", &s, t).await.is_ok()
    } else {
        false
    };
    Json(json!({"success":true,"settings":s,"active":active,"systemDns":system()}))
}
pub async fn put(Json(s): Json<Settings>) -> Json<Value> {
    let task = tokio::spawn(async move {
        let _g = CHANGE.lock().await;
        activate(s, true).await
    });
    match task.await {
        Ok(Ok(())) => get().await,
        Ok(Err(e)) => fail(e),
        Err(e) => fail(e.to_string()),
    }
}
pub fn start() {
    tokio::spawn(async {
        loop {
            {
                let _g = CHANGE.lock().await;
                if let Ok(s) = read()
                    && s.enabled()
                    && let Err(e) = activate(s, false).await
                {
                    crate::logger::log("WARN", format!("LAN DNS: {e}"))
                }
            }
            tokio::time::sleep(Duration::from_secs(45)).await;
        }
    });
}
#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn tcp_dns_framing() {
        let (client, mut server) = tokio::io::duplex(128);
        let echo = async {
            let length = server.read_u16().await.unwrap();
            let mut packet = vec![0; length as usize];
            server.read_exact(&mut packet).await.unwrap();
            assert_eq!(packet, PROBE);
            packet[2] |= 128;
            server.write_u16(length).await.unwrap();
            server.write_all(&packet).await.unwrap();
        };
        let (response, _) = tokio::join!(framed(client, PROBE), echo);
        assert!(valid_reply(PROBE, &response.unwrap(), PROBE.len()));
    }
    #[test]
    fn dns_inputs() {
        let mut s = default_config();
        assert!(!s.enabled());
        s.protected_dns = true;
        s.provider = "custom".into();
        for url in ["http://test.org", "tls://test.org/path", "https://user@a.com", "tls://host:0"] {
            s.custom_url = url.into();
            assert!(s.validate().is_err())
        }
        s.custom_url = "tls://1.1.1.1:853".into();
        assert!(s.validate().is_ok());
        assert!(!question(PROBE).unwrap().1);
        let mut q = PROBE[..20].to_vec();
        q.extend_from_slice(b"\x02RU\0\0\x01\0\x01");
        assert!(question(&q).unwrap().1);
        for i in 0..PROBE.len() {
            assert!(question(&PROBE[..i]).is_none())
        }
    }
    #[test]
    fn dns_lan_scope() {
        let local = args("tcp", false, 2000000000);
        assert!(local.iter().any(|x| x == "LOCAL"));
        let all = args("udp", true, 2000000000);
        assert!(!all.iter().any(|x| x == "LOCAL"));
        assert!(all.iter().any(|x| x == "--datestop"));
    }
    #[test]
    fn dns_ttl() {
        let mut r = PROBE.to_vec();
        r[2] = 129;
        r[7] = 1;
        r.extend_from_slice(&[192, 12, 0, 1, 0, 1, 0, 0, 0, 30, 0, 4, 1, 2, 3, 4]);
        assert!(valid_reply(PROBE, &r, PROBE.len()));
        assert_eq!(lifetime(PROBE, &r).unwrap().1, 30);
        r[7] = 2;
        assert!(lifetime(PROBE, &r).is_none());
    }
}
