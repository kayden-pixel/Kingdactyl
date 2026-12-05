// SPDX-License-Identifier: GPL-3.0-only
package dev.kingdactyl;

import com.sun.net.httpserver.HttpServer;
import java.io.IOException;
import java.net.InetSocketAddress;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.nio.charset.StandardCharsets;
import java.time.Duration;

/** Real loopback HTTP checks without a Discord account, Paper runtime or external requests. */
public final class BridgeTransportChecks {
    public static void main(String[] args) throws Exception {
        var server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        server.createContext("/small", exchange -> {
            boolean authorized = "Bearer local-test-only".equals(exchange.getRequestHeaders().getFirst("Authorization"));
            byte[] data = (authorized ? "{\"protocol\":1}" : "unauthorized").getBytes(StandardCharsets.UTF_8);
            exchange.sendResponseHeaders(authorized ? 200 : 401, data.length);
            try (var body = exchange.getResponseBody()) { body.write(data); }
        });
        for (String route : new String[]{"/large", "/chunked"}) server.createContext(route, exchange -> {
            byte[] data = new byte[10000];
            exchange.sendResponseHeaders(200, route.equals("/chunked") ? 0 : data.length);
            try (var body = exchange.getResponseBody()) { body.write(data); } catch (IOException expectedCancellation) { }
        });
        server.start();
        try (var client = HttpClient.newHttpClient()) {
            var base = URI.create("http://127.0.0.1:" + server.getAddress().getPort());
            var request = HttpRequest.newBuilder(base.resolve("/small")).timeout(Duration.ofSeconds(3)).header("Authorization", "Bearer local-test-only").build();
            var response = client.send(request, new BoundedTextHandler(100));
            if (response.statusCode() != 200 || !response.body().equals("{\"protocol\":1}")) throw new AssertionError("Authenticated response mismatch");
            if (client.send(HttpRequest.newBuilder(base.resolve("/small")).build(), new BoundedTextHandler(100)).statusCode() != 401) throw new AssertionError("Authentication was not checked");
            for (String route : new String[]{"/large", "/chunked"}) {
                boolean rejected = false;
                try { client.send(HttpRequest.newBuilder(base.resolve(route)).timeout(Duration.ofSeconds(3)).build(), new BoundedTextHandler(100)); }
                catch (IOException expected) { rejected = true; }
                if (!rejected) throw new AssertionError("Oversized response accepted: " + route);
            }
            System.out.println("Bridge transport: authenticated response, unauthorized response, declared and chunked limits passed.");
        } finally { server.stop(0); }
    }
}
