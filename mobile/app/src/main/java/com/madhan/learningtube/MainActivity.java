package com.madhan.learningtube;

import android.annotation.SuppressLint;
import android.Manifest;
import android.app.Activity;
import android.content.Intent;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.util.Log;
import android.view.View;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.webkit.ConsoleMessage;
import android.webkit.JavascriptInterface;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.widget.Toast;

import androidx.core.content.FileProvider;
import androidx.webkit.WebViewAssetLoader;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;

public class MainActivity extends Activity {
    private static final String DESKTOP_UA =
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 " +
            "(KHTML, like Gecko) Chrome/124.0 Safari/537.36";
    private static final String APP_ORIGIN = "https://appassets.androidplatform.net";
    private static final String INNERTUBE_KEY = "AIzaSyAO_FJ2SlqU8Q4STEHLGCilw_Y9_11qcW8";

    private WebView webView;

    @SuppressLint("SetJavaScriptEnabled")
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        webView = new WebView(this);
        FrameLayout container = new FrameLayout(this);
        container.addView(webView, new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT,
                FrameLayout.LayoutParams.MATCH_PARENT));
        setContentView(container);

        // Draw edge-to-edge and pad the CONTAINER with the real insets. Padding
        // is applied to a plain ViewGroup because WebView content does not
        // always respect padding on the WebView itself.
        // (Must run after setContentView: the window's decor doesn't exist before.)
        if (Build.VERSION.SDK_INT >= 30) {
            getWindow().setDecorFitsSystemWindows(false);
            WindowInsetsController controller = getWindow().getInsetsController();
            if (controller != null) {
                controller.setSystemBarsAppearance(
                        0,
                        WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS
                                | WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS);
            }
        } else {
            getWindow().getDecorView().setSystemUiVisibility(
                    View.SYSTEM_UI_FLAG_LAYOUT_STABLE | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN);
        }
        getWindow().setStatusBarColor(Color.TRANSPARENT);
        getWindow().setNavigationBarColor(Color.TRANSPARENT);

        container.setOnApplyWindowInsetsListener((view, insets) -> {
            int top;
            int bottom;
            if (Build.VERSION.SDK_INT >= 30) {
                android.graphics.Insets bars = insets.getInsets(
                        WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout());
                top = bars.top;
                bottom = bars.bottom;
            } else {
                top = insets.getSystemWindowInsetTop();
                bottom = insets.getSystemWindowInsetBottom();
            }
            view.setPadding(0, top, 0, bottom);
            return insets;
        });

        if (Build.VERSION.SDK_INT >= 33
                && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS)
                        != PackageManager.PERMISSION_GRANTED) {
            requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS}, 1);
        }

        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setMediaPlaybackRequiresUserGesture(false);
        settings.setUserAgentString(
                "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 " +
                "(KHTML, like Gecko) Chrome/124.0 Mobile Safari/537.36");

        // Serve the bundled assets from a virtual https origin. YouTube embeds
        // refuse to play without a real origin/Referer (error 153).
        WebViewAssetLoader assetLoader = new WebViewAssetLoader.Builder()
                .addPathHandler("/assets/", new WebViewAssetLoader.AssetsPathHandler(this))
                .build();

        webView.addJavascriptInterface(new Bridge(this), "LTBridge");
        MediaPlaybackService.webViewRef = new java.lang.ref.WeakReference<>(webView);
        webView.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onConsoleMessage(ConsoleMessage message) {
                Log.d("LearningTube", message.message() + " @" + message.sourceId() + ":" + message.lineNumber());
                return true;
            }
        });
        webView.setWebViewClient(new WebViewClient() {
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                return assetLoader.shouldInterceptRequest(request.getUrl());
            }

            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri uri = request.getUrl();
                if ("https".equals(uri.getScheme()) && APP_ORIGIN.contains(uri.getHost())) {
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
        webView.loadUrl(APP_ORIGIN + "/assets/index.html");
    }

    @Override
    protected void onPause() {
        // Intentionally NOT pausing the WebView so media keeps playing in the
        // background. Android may still stop it after a while on low memory.
        super.onPause();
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
        public String getVersionName() {
            try {
                return packageInfo().versionName;
            } catch (Exception error) {
                return "?";
            }
        }

        @JavascriptInterface
        public int getVersionCode() {
            try {
                PackageInfo info = packageInfo();
                if (Build.VERSION.SDK_INT >= 28) {
                    return (int) info.getLongVersionCode();
                }
                //noinspection deprecation
                return info.versionCode;
            } catch (Exception error) {
                return 0;
            }
        }

        private PackageInfo packageInfo() throws Exception {
            return activity.getPackageManager().getPackageInfo(activity.getPackageName(), 0);
        }

        /** For each /shorts/<id> URL: true when it is a real Short, false otherwise. */
        @JavascriptInterface
        public String probeShorts(String urlsJson) {
            JSONArray results = new JSONArray();
            ExecutorService pool = Executors.newFixedThreadPool(6);
            try {
                JSONArray urls = new JSONArray(urlsJson);
                List<Future<Boolean>> futures = new ArrayList<>();
                for (int i = 0; i < urls.length(); i++) {
                    final String url = urls.getString(i);
                    futures.add(pool.submit(() -> isShortUrl(url)));
                }
                for (Future<Boolean> future : futures) {
                    try {
                        results.put(future.get());
                    } catch (Exception error) {
                        results.put(false);
                    }
                }
            } catch (Exception error) {
                // return whatever was collected
            } finally {
                pool.shutdown();
            }
            return results.toString();
        }

        private static boolean isShortUrl(String url) {
            HttpURLConnection connection = null;
            try {
                connection = (HttpURLConnection) new URL(url).openConnection();
                connection.setInstanceFollowRedirects(false);
                connection.setRequestProperty("User-Agent", DESKTOP_UA);
                connection.setRequestProperty("Cookie", "CONSENT=YES+1");
                connection.setConnectTimeout(10000);
                connection.setReadTimeout(10000);
                int code = connection.getResponseCode();
                // Real Shorts stay on /shorts (200); normal videos redirect to /watch.
                return code == 200;
            } catch (Exception error) {
                return false;
            } finally {
                if (connection != null) {
                    connection.disconnect();
                }
            }
        }

        /** Returns the duration in seconds for each video id (0 = unknown). */
        @JavascriptInterface
        public String fetchDurations(String idsJson) {
            JSONArray results = new JSONArray();
            ExecutorService pool = Executors.newFixedThreadPool(6);
            try {
                JSONArray ids = new JSONArray(idsJson);
                List<Future<Integer>> futures = new ArrayList<>();
                for (int i = 0; i < ids.length(); i++) {
                    final String id = ids.getString(i);
                    futures.add(pool.submit(() -> fetchDuration(id)));
                }
                for (Future<Integer> future : futures) {
                    try {
                        results.put(future.get());
                    } catch (Exception error) {
                        results.put(0);
                    }
                }
            } catch (Exception error) {
                // return whatever was collected
            } finally {
                pool.shutdown();
            }
            return results.toString();
        }

        private static int fetchDuration(String videoId) {
            HttpURLConnection connection = null;
            try {
                URL url = new URL("https://www.youtube.com/youtubei/v1/player?key=" + INNERTUBE_KEY);
                connection = (HttpURLConnection) url.openConnection();
                connection.setRequestMethod("POST");
                connection.setDoOutput(true);
                connection.setRequestProperty("Content-Type", "application/json");
                connection.setRequestProperty("User-Agent", DESKTOP_UA);
                connection.setRequestProperty("Cookie", "CONSENT=YES+1");
                connection.setConnectTimeout(15000);
                connection.setReadTimeout(15000);
                String body = "{\"context\":{\"client\":{\"clientName\":\"WEB\","
                        + "\"clientVersion\":\"2.20240101.00.00\",\"hl\":\"en\"}},"
                        + "\"videoId\":\"" + videoId + "\"}";
                try (OutputStream output = connection.getOutputStream()) {
                    output.write(body.getBytes("UTF-8"));
                }
                if (connection.getResponseCode() >= 400) {
                    return 0;
                }
                ByteArrayOutputStream buffer = new ByteArrayOutputStream();
                try (InputStream input = connection.getInputStream()) {
                    byte[] chunk = new byte[8192];
                    int read;
                    while ((read = input.read(chunk)) != -1) {
                        buffer.write(chunk, 0, read);
                    }
                }
                JSONObject data = new JSONObject(buffer.toString("UTF-8"));
                JSONObject details = data.optJSONObject("videoDetails");
                return details != null ? details.optInt("lengthSeconds", 0) : 0;
            } catch (Exception error) {
                return 0;
            } finally {
                if (connection != null) {
                    connection.disconnect();
                }
            }
        }

        @JavascriptInterface
        public void startPlaybackService(String title) {
            try {
                Intent intent = new Intent(activity, MediaPlaybackService.class);
                intent.putExtra(MediaPlaybackService.EXTRA_TITLE,
                        title == null || title.isEmpty() ? "Learning Tube" : title);
                if (Build.VERSION.SDK_INT >= 26) {
                    activity.startForegroundService(intent);
                } else {
                    activity.startService(intent);
                }
            } catch (Exception ignored) {
                // background start restrictions on some Android versions
            }
        }

        @JavascriptInterface
        public void stopPlaybackService() {
            try {
                activity.stopService(new Intent(activity, MediaPlaybackService.class));
            } catch (Exception ignored) {
                // ignore
            }
        }

        /** Downloads the APK and opens the system installer. Runs in the background. */
        @JavascriptInterface
        public void downloadAndInstall(String apkUrl) {
            new Thread(() -> {
                try {
                    File apk = new File(activity.getCacheDir(), "update.apk");
                    HttpURLConnection connection = (HttpURLConnection) new URL(apkUrl).openConnection();
                    connection.setRequestProperty("User-Agent", DESKTOP_UA);
                    connection.setConnectTimeout(20000);
                    connection.setReadTimeout(60000);
                    try (InputStream input = connection.getInputStream();
                         FileOutputStream output = new FileOutputStream(apk)) {
                        byte[] buffer = new byte[8192];
                        int read;
                        while ((read = input.read(buffer)) != -1) {
                            output.write(buffer, 0, read);
                        }
                    }
                    Uri uri = FileProvider.getUriForFile(
                            activity, activity.getPackageName() + ".fileprovider", apk);
                    Intent intent = new Intent(Intent.ACTION_VIEW);
                    intent.setDataAndType(uri, "application/vnd.android.package-archive");
                    intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
                    activity.runOnUiThread(() -> {
                        try {
                            activity.startActivity(intent);
                        } catch (Exception error) {
                            toast("Could not open installer: " + error.getMessage());
                        }
                    });
                } catch (Exception error) {
                    activity.runOnUiThread(() -> toast("Update failed: " + error.getMessage()));
                }
            }).start();
        }

        private void toast(String message) {
            Toast.makeText(activity, message, Toast.LENGTH_LONG).show();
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
                connection.setRequestProperty("User-Agent", DESKTOP_UA);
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
