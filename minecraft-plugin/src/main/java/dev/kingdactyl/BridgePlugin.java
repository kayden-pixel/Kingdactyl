package dev.kingdactyl;

import com.google.gson.Gson;
import com.google.gson.JsonObject;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.time.Duration;
import java.util.LinkedHashSet;
import java.util.UUID;
import java.util.concurrent.ConcurrentLinkedQueue;
import java.util.concurrent.atomic.AtomicBoolean;
import org.bukkit.Bukkit;
import org.bukkit.command.Command;
import org.bukkit.command.CommandSender;
import org.bukkit.entity.Player;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.player.AsyncPlayerChatEvent;
import org.bukkit.event.player.PlayerJoinEvent;
import org.bukkit.event.player.PlayerQuitEvent;
import org.bukkit.plugin.java.JavaPlugin;

/** Independent implementation. No Discord bot credentials or arbitrary console access. */
public final class BridgePlugin extends JavaPlugin implements Listener {
    private static final int PROTOCOL = 1;
    private final Gson gson = new Gson();
    private final ConcurrentLinkedQueue<JsonObject> events = new ConcurrentLinkedQueue<>();
    private final LinkedHashSet<String> received = new LinkedHashSet<>();
    private final AtomicBoolean polling = new AtomicBoolean();
    private HttpClient client;
    private URI panel;
    private String token;
    private volatile boolean connected;
    private long lastWarning;

    @Override public void onEnable() {
        saveDefaultConfig();
        token = getConfig().getString("bridge-token", "");
        try {
            panel = URI.create(getConfig().getString("panel-url", "http://127.0.0.1:8080"));
            boolean local = "127.0.0.1".equals(panel.getHost()) || "localhost".equals(panel.getHost());
            if (token.length() < 32 || panel.getHost() == null || panel.getUserInfo() != null
                    || panel.getQuery() != null || panel.getFragment() != null
                    || !("https".equals(panel.getScheme()) || (local && "http".equals(panel.getScheme()))))
                throw new IllegalArgumentException();
        } catch (IllegalArgumentException error) {
            getLogger().warning("Bridge disabled: configure a valid HTTPS/loopback panel address and private token.");
            Bukkit.getPluginManager().disablePlugin(this); return;
        }
        client = HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(5)).followRedirects(HttpClient.Redirect.NEVER).build();
        Bukkit.getPluginManager().registerEvents(this, this);
        enqueue("startup", null, "");
        Bukkit.getScheduler().runTaskTimerAsynchronously(this, this::poll, 20L, 40L);
    }
    private HttpRequest request(String endpoint) {
        return HttpRequest.newBuilder(panel.resolve(endpoint)).timeout(Duration.ofSeconds(5))
                .header("Authorization", "Bearer " + token).header("Content-Type", "application/json").build();
    }
    private HttpResponse<String> send(String endpoint, JsonObject payload) throws Exception {
        HttpRequest base = request(endpoint);
        HttpRequest req = HttpRequest.newBuilder(base.uri()).timeout(Duration.ofSeconds(5))
                .header("Authorization", "Bearer " + token).header("Content-Type", "application/json")
                .POST(HttpRequest.BodyPublishers.ofString(gson.toJson(payload))).build();
        return client.send(req, HttpResponse.BodyHandlers.ofString());
    }
    private void enqueue(String type, Player player, String text) {
        if (events.size() >= 200) return;
        JsonObject event = new JsonObject(); event.addProperty("protocol", PROTOCOL);
        event.addProperty("id", UUID.randomUUID().toString()); event.addProperty("type", type);
        event.addProperty("text", text.substring(0, Math.min(text.length(), 1000)));
        if (player != null) { event.addProperty("player", player.getName()); event.addProperty("uuid", player.getUniqueId().toString()); }
        events.add(event);
    }
    private void poll() {
        if (!polling.compareAndSet(false, true)) return;
        try {
            for (int i = 0; i < 10 && !events.isEmpty(); i++) {
                JsonObject event = events.peek(); if (event == null) break;
                HttpResponse<String> response = send("/api/bridge/events", event);
                if (response.statusCode() != 200) throw new IllegalStateException();
                JsonObject result = gson.fromJson(response.body(), JsonObject.class);
                if (result.get("protocol").getAsInt() != PROTOCOL) throw new IllegalStateException();
                events.poll();
                if ("link".equals(event.get("type").getAsString())) {
                    String player = event.get("player").getAsString(); boolean ok = result.has("linked") && result.get("linked").getAsBoolean();
                    Bukkit.getScheduler().runTask(this, () -> { Player p = Bukkit.getPlayerExact(player); if (p != null) p.sendMessage(ok ? "Discord account linked." : "Link failed. Request a fresh private code in Discord."); });
                }
            }
            HttpResponse<String> response = client.send(request("/api/bridge/messages"), HttpResponse.BodyHandlers.ofString());
            if (response.statusCode() != 200 || response.body().length() > 200_000) throw new IllegalStateException();
            JsonObject body = gson.fromJson(response.body(), JsonObject.class);
            if (body.get("protocol").getAsInt() != PROTOCOL) throw new IllegalStateException();
            for (var item : body.getAsJsonArray("messages")) {
                JsonObject message = item.getAsJsonObject(); String id = message.get("id").getAsString();
                if (!received.add(id)) continue;
                if (received.size() > 1000) received.remove(received.iterator().next());
                String text = message.get("text").getAsString().replaceAll("[\\r\\n\\u0000]", " ");
                String safe = text.substring(0, Math.min(text.length(), 1200));
                Bukkit.getScheduler().runTask(this, () -> Bukkit.broadcastMessage(safe));
            }
            if (!connected) getLogger().info("Kingdactyl bridge connected (protocol 1).");
            connected = true;
        } catch (Exception error) {
            if (connected || System.currentTimeMillis() - lastWarning > 60000) {
                getLogger().warning("Kingdactyl bridge offline; retrying. Check panel status, token and protocol version.");
                lastWarning = System.currentTimeMillis();
            }
            connected = false;
        } finally { polling.set(false); }
    }
    @EventHandler(priority=EventPriority.MONITOR, ignoreCancelled=true)
    public void chat(AsyncPlayerChatEvent event) { enqueue("chat", event.getPlayer(), event.getMessage()); }
    @EventHandler public void join(PlayerJoinEvent event) { enqueue("join", event.getPlayer(), ""); }
    @EventHandler public void leave(PlayerQuitEvent event) { enqueue("leave", event.getPlayer(), ""); }
    @Override public boolean onCommand(CommandSender sender, Command command, String label, String[] args) {
        if (command.getName().equalsIgnoreCase("kdbridge")) { sender.sendMessage(connected ? "Bridge connected." : "Bridge offline / retrying."); return true; }
        if (!(sender instanceof Player player) || args.length != 1 || !args[0].matches("[a-f0-9]{16}")) return false;
        if (events.size() >= 200) { player.sendMessage("Bridge queue is full; try again later."); return true; }
        JsonObject event = new JsonObject(); event.addProperty("protocol", PROTOCOL); event.addProperty("id", UUID.randomUUID().toString()); event.addProperty("type", "link"); event.addProperty("player", player.getName()); event.addProperty("uuid", player.getUniqueId().toString()); event.addProperty("code", args[0]); events.add(event);
        player.sendMessage("Link request queued. Never share the private code."); return true;
    }
    @Override public void onDisable() {
        Bukkit.getScheduler().cancelTasks(this);
        connected = false;
        if (client != null) {
            try {
                JsonObject event = new JsonObject(); event.addProperty("protocol", PROTOCOL); event.addProperty("id", UUID.randomUUID().toString()); event.addProperty("type", "shutdown");
                send("/api/bridge/events", event);
            } catch (Exception ignored) { /* Shutdown notification is best-effort. */ }
            client.shutdown();
        }
        events.clear(); received.clear();
    }
}
