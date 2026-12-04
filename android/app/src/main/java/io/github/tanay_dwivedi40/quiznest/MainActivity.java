package io.github.tanay_dwivedi40.quiznest;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.speech.tts.TextToSpeech;
import android.speech.tts.UtteranceProgressListener;
import android.speech.tts.Voice;
import android.util.Log;
import android.view.ViewGroup;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.webkit.JavascriptInterface;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.widget.Toast;

import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.util.Collections;
import java.util.Locale;
import java.util.Set;

public final class MainActivity extends Activity {
    private static final String TAG = "QuizNest";
    private static final String HOST = "appassets.androidplatform.net";
    private static final String HOME = "https://" + HOST + "/index.html";
    private static final String POLICY_PATH = "/privacy-policy.html";

    private WebView web;
    private TextToSpeech tts;
    private Voice offlineVoice;
    private boolean foreground;

    @Override
    public void onCreate(Bundle state) {
        super.onCreate(state);
        web = new WebView(this);
        FrameLayout root = new FrameLayout(this);
        root.setBackgroundColor(0xfff8f9fd);
        root.addView(web, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        if (Build.VERSION.SDK_INT >= 35) {
            int lightBars = WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS
                    | WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS;
            root.setOnApplyWindowInsetsListener((view, insets) -> {
                WindowInsetsController controller = view.getWindowInsetsController();
                if (controller != null) controller.setSystemBarsAppearance(lightBars, lightBars);
                var safe = insets.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout());
                view.setPadding(safe.left, safe.top, safe.right, safe.bottom);
                return insets;
            });
        }
        web.getSettings().setJavaScriptEnabled(true);
        web.getSettings().setDomStorageEnabled(true);
        web.getSettings().setAllowFileAccess(false);
        web.getSettings().setAllowContentAccess(false);
        web.addJavascriptInterface(new Narration(), "QuizNestAndroid");
        web.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri url = request.getUrl();
                if (!request.isForMainFrame()) return true;
                if (isLocal(url) && ("/index.html".equals(url.getEncodedPath())
                        || POLICY_PATH.equals(url.getEncodedPath()))) return false;
                if (request.hasGesture() && ("https://opentdb.com/".equals(url.toString())
                        || "https://creativecommons.org/licenses/by-sa/4.0/".equals(url.toString())
                        || "https://github.com/tanay-dwivedi40/QuizNest/issues".equals(url.toString()))) {
                    try {
                        startActivity(new Intent(Intent.ACTION_VIEW, url));
                    } catch (ActivityNotFoundException error) {
                        Log.w(TAG, "No browser available", error);
                        Toast.makeText(MainActivity.this, "No browser is available to open this link.", Toast.LENGTH_SHORT).show();
                    }
                }
                return true;
            }

            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                Uri url = request.getUrl();
                String path = url.getEncodedPath();
                String mime = "";
                if (isLocal(url) && path != null && "GET".equals(request.getMethod())) {
                    mime = switch (path) {
                        case "/index.html", POLICY_PATH -> "text/html";
                        case "/styles.css" -> "text/css";
                        case "/app.js", "/question-bank.js" -> "text/javascript";
                        case "/icon.svg" -> "image/svg+xml";
                        case "/icon-192.png", "/icon-512.png" -> "image/png";
                        case "/manifest.webmanifest" -> "application/manifest+json";
                        default -> "";
                    };
                }
                if (!mime.isEmpty()) {
                    try {
                        return new WebResourceResponse(mime, mime.equals("image/png") ? null : "UTF-8",
                                200, "OK", Collections.singletonMap("Content-Security-Policy",
                                "default-src 'self'; style-src 'self' 'unsafe-inline'; frame-src 'none'; "
                                        + "connect-src 'none'; object-src 'none'; base-uri 'none'"),
                                getAssets().open(path.substring(1)));
                    } catch (IOException error) {
                        Log.e(TAG, "Missing bundled asset: " + path, error);
                    }
                }
                return new WebResourceResponse("text/plain", "UTF-8", 404, "Not Found",
                        Collections.emptyMap(), new ByteArrayInputStream(new byte[0]));
            }
        });
        setContentView(root);
        Handler main = new Handler(Looper.getMainLooper());
        tts = new TextToSpeech(this, status -> main.post(() -> initVoice(status)));
        web.loadUrl(HOME);
    }

    private static boolean isLocal(Uri url) {
        return "https".equals(url.getScheme()) && HOST.equals(url.getEncodedAuthority());
    }

    private void initVoice(int status) {
        if (tts == null) return;
        if (status != TextToSpeech.SUCCESS) {
            Log.w(TAG, "Android text-to-speech could not initialize: " + status);
            return;
        }
        Set<Voice> voices = tts.getVoices();
        if (voices != null) {
            offlineVoice = voices.stream()
                    .filter(voice -> !voice.isNetworkConnectionRequired()
                            && !voice.getFeatures().contains(TextToSpeech.Engine.KEY_FEATURE_NOT_INSTALLED)
                            && "en".equals(voice.getLocale().getLanguage()))
                    .sorted((a, b) -> Boolean.compare(!Locale.US.equals(a.getLocale()), !Locale.US.equals(b.getLocale())))
                    .findFirst().orElse(null);
        }
        tts.setSpeechRate(0.96f);
        tts.setOnUtteranceProgressListener(new UtteranceProgressListener() {
            @Override public void onStart(String id) { voiceEvent(id, "start"); }
            @Override public void onDone(String id) { voiceEvent(id, "end"); }
            @Override public void onError(String id) { voiceEvent(id, "error"); }
        });
    }

    private void voiceEvent(String id, String event) {
        runOnUiThread(() -> {
            if (web != null && id.matches("[0-9]+")) {
                web.evaluateJavascript("window.quizNestVoiceEvent?.(" + id + ",'" + event + "')", null);
            }
        });
    }

    private final class Narration {
        @JavascriptInterface
        public void speak(String text, int request) {
            runOnUiThread(() -> {
                String id = Integer.toString(request);
                if (!foreground || tts == null || offlineVoice == null) {
                    voiceEvent(id, "unavailable");
                } else if (text == null || text.isEmpty() || text.length() > TextToSpeech.getMaxSpeechInputLength()
                        || tts.setVoice(offlineVoice) != TextToSpeech.SUCCESS
                        || tts.speak(text, TextToSpeech.QUEUE_FLUSH, null, id) != TextToSpeech.SUCCESS) {
                    voiceEvent(id, "error");
                }
            });
        }

        @JavascriptInterface
        public void stop() {
            runOnUiThread(() -> { if (tts != null) tts.stop(); });
        }
    }

    @Override
    public void onBackPressed() {
        if (("https://" + HOST + POLICY_PATH).equals(web.getUrl())) {
            web.goBack();
            return;
        }
        web.evaluateJavascript("window.quizNestAndroidBack?.() === true", handled -> {
            if (!"true".equals(handled) && !isFinishing()) finish();
        });
    }

    @Override
    protected void onResume() {
        super.onResume();
        foreground = true;
        web.onResume();
    }

    @Override
    protected void onPause() {
        foreground = false;
        if (tts != null) tts.stop();
        web.onPause();
        super.onPause();
    }

    @Override
    protected void onDestroy() {
        if (tts != null) {
            tts.shutdown();
            tts = null;
        }
        web.removeJavascriptInterface("QuizNestAndroid");
        ((ViewGroup) web.getParent()).removeView(web);
        web.destroy();
        web = null;
        super.onDestroy();
    }
}
