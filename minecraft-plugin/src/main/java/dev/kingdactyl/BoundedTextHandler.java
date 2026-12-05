// SPDX-License-Identifier: GPL-3.0-only
package dev.kingdactyl;

import java.io.IOException;
import java.net.http.HttpResponse;
import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.concurrent.CompletionStage;
import java.util.concurrent.Flow;

/** Cancels oversized responses while receiving them, before building a large String. */
final class BoundedTextHandler implements HttpResponse.BodyHandler<String> {
    private final int limit;
    BoundedTextHandler(int limit) {
        if (limit < 1) throw new IllegalArgumentException("Invalid response limit");
        this.limit = limit;
    }
    @Override public HttpResponse.BodySubscriber<String> apply(HttpResponse.ResponseInfo info) {
        var delegate = HttpResponse.BodySubscribers.ofString(StandardCharsets.UTF_8);
        return new HttpResponse.BodySubscriber<>() {
            private Flow.Subscription subscription;
            private long bytes;
            private boolean failed;
            @Override public CompletionStage<String> getBody() { return delegate.getBody(); }
            @Override public void onSubscribe(Flow.Subscription incoming) {
                subscription = incoming;
                delegate.onSubscribe(incoming);
                if (info.headers().firstValueAsLong("Content-Length").orElse(0) > limit) reject();
            }
            private void reject() {
                if (failed) return;
                failed = true;
                subscription.cancel();
                delegate.onError(new IOException("Bridge response exceeded its size limit"));
            }
            @Override public void onNext(List<ByteBuffer> buffers) {
                if (failed) return;
                for (ByteBuffer buffer : buffers) bytes += buffer.remaining();
                if (bytes > limit) { reject(); return; }
                delegate.onNext(buffers);
            }
            @Override public void onError(Throwable error) {
                if (!failed) { failed = true; delegate.onError(error); }
            }
            @Override public void onComplete() { if (!failed) delegate.onComplete(); }
        };
    }
}
