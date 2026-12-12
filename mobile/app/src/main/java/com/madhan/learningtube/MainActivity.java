package com.madhan.learningtube;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;
import android.webkit.JavascriptInterface;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;

public class MainActivity extends Activity {
    private WebView webView;

    @SuppressLint("SetJavaScriptEnabled")
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        webView = new WebView(this);
        setContentView(webView);

        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setAllowFileAccess(true);
        settings.setAllowUniversalAccessFromFileURLs(true);
        settings.setUserAgentString(
                "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 " +
                "(KHTML, like Gecko) Chrome/124.0 Mobile Safari/537.36");

        webView.addJavascriptInterface(new Bridge(this), "LTBridge");
        webView.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri uri = request.getUrl();
                if ("file".equals(uri.getScheme())) {
                    return false;
                }
                try {
                    startActivity(new Intent(Intent.ACTION_VIEW, uri));
                } catch (Exception ignored) {
                    // no app can handle this link
                }
                return true;
            }
        });
        webView.loadUrl("file:///android_asset/index.html");
    }

    @Override
    public void onBackPressed() {
        if (webView != null && webView.canGoBack()) {
            webView.goBack();
        } else {
            super.onBackPressed();
        }
    }

    /** Exposed to JavaScript as window.LTBridge. */
    public static class Bridge {
        private final Activity activity;

        Bridge(Activity activity) {
            this.activity = activity;
        }

        @JavascriptInterface
        public void openUrl(String url) {
            try {
                Intent intent = new Intent(Intent.ACTION_VIEW, Uri.parse(url));
                intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                activity.startActivity(intent);
            } catch (Exception ignored) {
                // malformed url or no handler
            }
        }

        @JavascriptInterface
        public String fetchAll(String urlsJson) {
            JSONArray results = new JSONArray();
            try {
                JSONArray urls = new JSONArray(urlsJson);
                ExecutorService pool = Executors.newFixedThreadPool(6);
                List<Future<JSONObject>> futures = new ArrayList<>();
                for (int i = 0; i < urls.length(); i++) {
                    final String url = urls.getString(i);
                    futures.add(pool.submit(() -> fetchOne(url)));
                }
                for (Future<JSONObject> future : futures) {
                    try {
                        results.put(future.get());
                    } catch (Exception error) {
                        JSONObject failed = new JSONObject();
                        failed.put("ok", false);
                        failed.put("error", error.toString());
                        results.put(failed);
                    }
                }
                pool.shutdown();
            } catch (Exception error) {
                try {
                    JSONObject failed = new JSONObject();
                    failed.put("ok", false);
                    failed.put("error", error.toString());
                    results.put(failed);
                } catch (Exception ignored) {
                    // JSONObject.put never fails with string values
                }
            }
            return results.toString();
        }

        private static JSONObject fetchOne(String url) {
            JSONObject result = new JSONObject();
            HttpURLConnection connection = null;
            try {
                result.put("url", url);
                connection = (HttpURLConnection) new URL(url).openConnection();
                connection.setRequestProperty(
                        "User-Agent",
                        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 " +
                        "(KHTML, like Gecko) Chrome/124.0 Safari/537.36");
                connection.setRequestProperty("Accept-Language", "en-US,en;q=0.9");
                connection.setRequestProperty("Cookie", "CONSENT=YES+1");
                connection.setConnectTimeout(15000);
                connection.setReadTimeout(15000);
                int code = connection.getResponseCode();
                InputStream stream = code >= 400 ? connection.getErrorStream() : connection.getInputStream();
                ByteArrayOutputStream buffer = new ByteArrayOutputStream();
                if (stream != null) {
                    byte[] chunk = new byte[8192];
                    int read;
                    while ((read = stream.read(chunk)) != -1) {
                        buffer.write(chunk, 0, read);
                    }
                    stream.close();
                }
                result.put("ok", code < 400);
                result.put("body", buffer.toString("UTF-8"));
            } catch (Exception error) {
                try {
                    result.put("ok", false);
                    result.put("error", error.toString());
                } catch (Exception ignored) {
                    // JSONObject.put never fails with string values
                }
            } finally {
                if (connection != null) {
                    connection.disconnect();
                }
            }
            return result;
        }
    }
}
