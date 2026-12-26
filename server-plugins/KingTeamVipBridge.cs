using System;
using System.Collections.Generic;
using System.Linq;
using Newtonsoft.Json;
using Oxide.Core;
using Oxide.Core.Libraries;
using Oxide.Core.Plugins;

namespace Oxide.Plugins
{
    [Info("KingTeamVipBridge", "KINGTEAM", "1.0.1")]
    [Description("Shopier ile doğrulanan VIP siparişlerini güvenli biçimde Rust VIP gruplarına ve Kits'e uygular.")]
    public class KingTeamVipBridge : RustPlugin
    {
        [PluginReference] private Plugin Kits;

        private PluginConfig _config;
        private StoredData _data;
        private bool _polling;
        private bool _connectionReported;
        private DateTime _lastPollErrorAt = DateTime.MinValue;
        private readonly HashSet<string> _inFlight = new HashSet<string>();

        private class PluginConfig
        {
            [JsonProperty(PropertyName = "Site adresi")]
            public string WorkerBaseUrl = "https://works-kgteam.kgteamkingteamworkersdev.workers.dev";
            [JsonProperty(PropertyName = "Sunucu bağlantı anahtarı")]
            public string BridgeToken = "";
            [JsonProperty(PropertyName = "Sipariş kontrol aralığı (saniye)")]
            public int PollSeconds = 20;
            [JsonProperty(PropertyName = "VIP paketleri")]
            public List<VipPackage> Packages = new List<VipPackage>
            {
                new VipPackage { Rank = "ER", Group = "vip_er", Kit = "er" },
                new VipPackage { Rank = "YÜZBAŞI", Group = "vip_yuzbasi", Kit = "yuzbasi" },
                new VipPackage { Rank = "ORGENERAL", Group = "vip_orgeneral", Kit = "orgeneral" }
            };
        }

        private class VipPackage
        {
            [JsonProperty(PropertyName = "Rütbe")] public string Rank;
            [JsonProperty(PropertyName = "Oxide grubu")] public string Group;
            [JsonProperty(PropertyName = "Kits kiti")] public string Kit;
        }

        private class JobsResponse { public List<VipJob> jobs = new List<VipJob>(); }
        private class VipJob
        {
            public string orderId;
            public string steamId;
            public string rank;
            public long expiresAt;
        }
        private class StoredData
        {
            public Dictionary<string, Membership> Memberships = new Dictionary<string, Membership>();
            public Dictionary<string, PendingKit> PendingKits = new Dictionary<string, PendingKit>();
            public HashSet<string> ProcessedOrders = new HashSet<string>();
        }
        private class Membership { public string Rank; public string Group; public long ExpiresAt; }
        private class PendingKit { public string SteamId; public string Kit; public string Rank; }

        protected override void LoadDefaultConfig()
        {
            _config = new PluginConfig();
            SaveConfig();
        }

        private void Init()
        {
            try { _config = Config.ReadObject<PluginConfig>(); }
            catch { PrintWarning("Ayar dosyası okunamadı; varsayılan ayarlar oluşturuluyor."); LoadDefaultConfig(); }
            if (_config == null) { LoadDefaultConfig(); }
            if (_config.Packages == null) _config.Packages = new PluginConfig().Packages;
            _config.WorkerBaseUrl = (_config.WorkerBaseUrl ?? "").TrimEnd('/');
            try { _data = Interface.Oxide.DataFileSystem.ReadObject<StoredData>(Name); }
            catch { _data = new StoredData(); }
            if (_data == null) _data = new StoredData();
            if (_data.Memberships == null) _data.Memberships = new Dictionary<string, Membership>();
            if (_data.PendingKits == null) _data.PendingKits = new Dictionary<string, PendingKit>();
            if (_data.ProcessedOrders == null) _data.ProcessedOrders = new HashSet<string>();
        }

        private void OnServerInitialized()
        {
            EnsureGroupsAndKitPermissions();
            timer.Every(Math.Max(10, _config.PollSeconds), PollShopierQueue);
            timer.Every(60f, CheckExpirations);
            CheckExpirations();
            if (string.IsNullOrWhiteSpace(_config.BridgeToken))
                PrintError("Sunucu bağlantı anahtarı boş. vip-bridge-setup.html sayfasındaki güncel anahtarı config dosyasına koy.");
        }

        private void OnPlayerConnected(BasePlayer player)
        {
            if (player == null) return;
            timer.Once(2f, () => DeliverPendingKits(player));
        }

        private void EnsureGroupsAndKitPermissions()
        {
            foreach (VipPackage package in _config.Packages)
            {
                if (package == null || string.IsNullOrWhiteSpace(package.Group)) continue;
                if (!permission.GroupExists(package.Group))
                    permission.CreateGroup(package.Group, package.Rank ?? package.Group, 0);
                if (!string.IsNullOrWhiteSpace(package.Kit))
                {
                    string kitPermission = "kits." + package.Kit.ToLowerInvariant();
                    try { permission.GrantGroupPermission(package.Group, kitPermission, this); }
                    catch (Exception ex) { PrintWarning("Kit izni verilemedi (" + kitPermission + "): " + ex.Message); }
                }
            }
        }

        private void PollShopierQueue()
        {
            if (_polling || string.IsNullOrWhiteSpace(_config.BridgeToken) || string.IsNullOrWhiteSpace(_config.WorkerBaseUrl)) return;
            _polling = true;
            var headers = new Dictionary<string, string> { ["Authorization"] = "Bearer " + _config.BridgeToken };
            webrequest.Enqueue(_config.WorkerBaseUrl + "/api/vip-bridge/jobs", null, (code, response) =>
            {
                _polling = false;
                if (code != 200 || string.IsNullOrWhiteSpace(response))
                {
                    if ((DateTime.UtcNow - _lastPollErrorAt).TotalSeconds >= 60)
                    {
                        _lastPollErrorAt = DateTime.UtcNow;
                        string detail = (response ?? string.Empty).Trim();
                        if (detail.Length > 180) detail = detail.Substring(0, 180);
                        PrintWarning("VIP kuyruğuna bağlanılamadı (HTTP " + code + "). " + detail);
                    }
                    return;
                }
                JobsResponse parsed;
                try { parsed = JsonConvert.DeserializeObject<JobsResponse>(response); }
                catch (Exception ex) { PrintWarning("VIP sipariş kuyruğu okunamadı: " + ex.Message); return; }
                if (parsed == null || parsed.jobs == null) return;
                if (!_connectionReported)
                {
                    _connectionReported = true;
                    Puts("VIP sipariş kuyruğu bağlantısı başarılı.");
                }
                foreach (VipJob job in parsed.jobs)
                {
                    if (job == null || string.IsNullOrWhiteSpace(job.orderId) || _inFlight.Contains(job.orderId)) continue;
                    _inFlight.Add(job.orderId);
                    ProcessJob(job);
                }
            }, this, RequestMethod.GET, headers, 15f);
        }

        private void ProcessJob(VipJob job)
        {
            if (_data.ProcessedOrders.Contains(job.orderId)) { Acknowledge(job); return; }
            if (!System.Text.RegularExpressions.Regex.IsMatch(job.steamId ?? "", @"^7656119\d{10}$"))
            {
                PrintWarning("VIP siparişindeki SteamID geçersiz. Sipariş: " + job.orderId);
                _inFlight.Remove(job.orderId);
                return;
            }
            VipPackage package = _config.Packages.FirstOrDefault(item => item != null &&
                string.Equals(item.Rank, job.rank, StringComparison.OrdinalIgnoreCase));
            if (package == null || string.IsNullOrWhiteSpace(package.Group))
            {
                PrintWarning("VIP paketi ayarda bulunamadı: " + (job.rank ?? "bilinmiyor"));
                _inFlight.Remove(job.orderId);
                return;
            }

            foreach (VipPackage other in _config.Packages)
                if (other != null && !string.IsNullOrWhiteSpace(other.Group) && other.Group != package.Group)
                    permission.RemoveUserGroup(job.steamId, other.Group);

            if (!permission.GroupExists(package.Group))
                permission.CreateGroup(package.Group, package.Rank ?? package.Group, 0);
            permission.AddUserGroup(job.steamId, package.Group);

            long expiresAt = job.expiresAt > 0 ? job.expiresAt : DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() + 30L * 24 * 60 * 60 * 1000;
            _data.Memberships[job.steamId] = new Membership { Rank = package.Rank, Group = package.Group, ExpiresAt = expiresAt };
            if (!string.IsNullOrWhiteSpace(package.Kit))
            {
                BasePlayer player = BasePlayer.FindByID(Convert.ToUInt64(job.steamId));
                if (player == null || !TryGiveKit(player, package.Kit))
                    _data.PendingKits[job.orderId] = new PendingKit { SteamId = job.steamId, Kit = package.Kit, Rank = package.Rank };
            }
            _data.ProcessedOrders.Add(job.orderId);
            SaveData();
            PrintWarning("Shopier VIP uygulandı: " + package.Rank + " / " + job.steamId);
            Acknowledge(job);
        }

        private bool TryGiveKit(BasePlayer player, string kitName)
        {
            if (player == null || Kits == null || string.IsNullOrWhiteSpace(kitName)) return false;
            try
            {
                object exists = Kits.Call("isKit", kitName);
                if (exists is bool && !(bool)exists) return false;
                object result = Kits.Call("GiveKit", player, kitName);
                return result == null || !(result is bool) || (bool)result;
            }
            catch (Exception ex) { PrintWarning("Kit verilemedi (" + kitName + "): " + ex.Message); return false; }
        }

        private void DeliverPendingKits(BasePlayer player)
        {
            if (player == null) return;
            string steamId = player.UserIDString;
            List<string> completed = new List<string>();
            foreach (KeyValuePair<string, PendingKit> pair in _data.PendingKits)
            {
                PendingKit pending = pair.Value;
                if (pending != null && pending.SteamId == steamId && TryGiveKit(player, pending.Kit))
                    completed.Add(pair.Key);
            }
            foreach (string orderId in completed) _data.PendingKits.Remove(orderId);
            if (completed.Count > 0) SaveData();
        }

        private void Acknowledge(VipJob job)
        {
            var headers = new Dictionary<string, string>
            {
                ["Authorization"] = "Bearer " + _config.BridgeToken,
                ["Content-Type"] = "application/json"
            };
            string body = JsonConvert.SerializeObject(new { orderId = job.orderId });
            webrequest.Enqueue(_config.WorkerBaseUrl + "/api/vip-bridge/ack", body, (code, response) =>
            {
                _inFlight.Remove(job.orderId);
                if (code < 200 || code >= 300) PrintWarning("Sipariş kuyruğu onaylanamadı: " + job.orderId);
            }, this, RequestMethod.POST, headers, 15f);
        }

        private void CheckExpirations()
        {
            long now = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
            List<string> expired = _data.Memberships.Where(pair => pair.Value != null && pair.Value.ExpiresAt > 0 && pair.Value.ExpiresAt <= now)
                .Select(pair => pair.Key).ToList();
            foreach (string steamId in expired)
            {
                Membership membership = _data.Memberships[steamId];
                if (membership != null && !string.IsNullOrWhiteSpace(membership.Group))
                    permission.RemoveUserGroup(steamId, membership.Group);
                _data.Memberships.Remove(steamId);
                foreach (string orderId in _data.PendingKits.Where(pair => pair.Value != null && pair.Value.SteamId == steamId).Select(pair => pair.Key).ToList())
                    _data.PendingKits.Remove(orderId);
                PrintWarning("VIP süresi bitti: " + steamId);
            }
            if (expired.Count > 0) SaveData();
        }

        private void SaveData()
        {
            Interface.Oxide.DataFileSystem.WriteObject(Name, _data);
        }
    }
}