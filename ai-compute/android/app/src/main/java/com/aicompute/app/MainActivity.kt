package com.aicompute.app

import android.annotation.SuppressLint
import android.content.ActivityNotFoundException
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.net.Uri
import android.os.Bundle
import android.provider.MediaStore
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.webkit.CookieManager
import android.webkit.JavascriptInterface
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Button
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.ProgressBar
import android.widget.TextView
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.content.FileProvider
import java.io.File
import java.net.HttpURLConnection
import java.net.URL

class MainActivity : ComponentActivity() {

    private lateinit var webView: WebView
    private lateinit var errorView: View
    private lateinit var progress: ProgressBar
    // 当前使用的服务器域名（可能来自远程配置，启动时确定）
    private var siteHost: String = Uri.parse(BuildConfig.SERVER_URL).host ?: ""

    private var fileCallback: ValueCallback<Array<Uri>>? = null
    private var cameraUri: Uri? = null
    private var lastBack = 0L

    // 证件上传：相册/文件 + 相机
    private val pickFile = registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { result ->
        val cb = fileCallback ?: return@registerForActivityResult
        fileCallback = null
        var uris: Array<Uri>? = null
        if (result.resultCode == RESULT_OK) {
            val data = result.data
            uris = when {
                data?.clipData != null -> Array(data.clipData!!.itemCount) { data.clipData!!.getItemAt(it).uri }
                data?.data != null -> arrayOf(data.data!!)
                cameraUri != null -> arrayOf(cameraUri!!) // 相机拍照返回时 data 为空
                else -> null
            }
        }
        cb.onReceiveValue(uris)
        cameraUri = null
    }

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        val root = FrameLayout(this)
        webView = WebView(this)
        progress = ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal).apply {
            isIndeterminate = true
            visibility = View.GONE
        }
        errorView = buildErrorView()
        root.addView(webView, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
        root.addView(progress, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 8, Gravity.TOP))
        root.addView(errorView, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
        setContentView(root)

        with(webView.settings) {
            javaScriptEnabled = true
            domStorageEnabled = true          // 保存登录状态和语言选择
            databaseEnabled = true
            allowFileAccess = false
            allowContentAccess = true
            mediaPlaybackRequiresUserGesture = true
            mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
            cacheMode = WebSettings.LOAD_DEFAULT
            setSupportMultipleWindows(false)  // target=_blank 也走 shouldOverrideUrlLoading
            javaScriptCanOpenWindowsAutomatically = false
            userAgentString = "$userAgentString AIComputeApp/${BuildConfig.VERSION_NAME}"
        }
        CookieManager.getInstance().setAcceptCookie(true)
        webView.setBackgroundColor(0xFFFFFFFF.toInt())
        webView.addJavascriptInterface(WebBridge(this), "AndroidBridge")

        webView.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                val uri = request.url
                if (isOwnSite(uri)) return false
                openExternal(uri.toString())
                return true
            }

            override fun onPageStarted(view: WebView, url: String?, favicon: Bitmap?) {
                progress.visibility = View.VISIBLE
            }

            override fun onPageFinished(view: WebView, url: String?) {
                progress.visibility = View.GONE
            }

            override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) {
                if (request.isForMainFrame) {
                    errorView.visibility = View.VISIBLE
                    progress.visibility = View.GONE
                }
            }
        }

        webView.webChromeClient = object : WebChromeClient() {
            override fun onShowFileChooser(view: WebView, callback: ValueCallback<Array<Uri>>, params: FileChooserParams): Boolean {
                fileCallback?.onReceiveValue(null)
                fileCallback = callback
                val pick = Intent(Intent.ACTION_GET_CONTENT).apply {
                    addCategory(Intent.CATEGORY_OPENABLE)
                    type = "image/*"
                }
                val extras = mutableListOf<Intent>()
                try {
                    val dir = File(cacheDir, "camera").apply { mkdirs() }
                    val photo = File.createTempFile("id_", ".jpg", dir)
                    cameraUri = FileProvider.getUriForFile(this@MainActivity, "$packageName.fileprovider", photo)
                    val cam = Intent(MediaStore.ACTION_IMAGE_CAPTURE).apply {
                        putExtra(MediaStore.EXTRA_OUTPUT, cameraUri)
                        addFlags(Intent.FLAG_GRANT_WRITE_URI_PERMISSION or Intent.FLAG_GRANT_READ_URI_PERMISSION)
                    }
                    if (cam.resolveActivity(packageManager) != null) extras.add(cam) else cameraUri = null
                } catch (e: Exception) {
                    cameraUri = null
                }
                val chooser = Intent.createChooser(pick, getString(R.string.choose)).apply {
                    putExtra(Intent.EXTRA_INITIAL_INTENTS, extras.toTypedArray())
                }
                return try {
                    pickFile.launch(chooser)
                    true
                } catch (e: ActivityNotFoundException) {
                    fileCallback = null
                    cameraUri = null
                    false
                }
            }
        }

        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                if (webView.canGoBack()) {
                    webView.goBack()
                } else {
                    val now = System.currentTimeMillis()
                    if (now - lastBack < 2000) finish() else {
                        lastBack = now
                        Toast.makeText(this@MainActivity, R.string.press_again, Toast.LENGTH_SHORT).show()
                    }
                }
            }
        })

        if (savedInstanceState != null) {
            webView.restoreState(savedInstanceState)
        } else {
            // 启动时确定服务器域名：优先读远程配置（不写死域名），失败则用缓存/内置默认
            progress.visibility = View.VISIBLE
            Thread {
                val resolved = fetchConfigUrl()
                val prefs = getSharedPreferences("cfg", Context.MODE_PRIVATE)
                val url = resolved ?: prefs.getString("server_url", null) ?: BuildConfig.SERVER_URL
                if (resolved != null) prefs.edit().putString("server_url", resolved).apply()
                runOnUiThread {
                    siteHost = Uri.parse(url).host ?: siteHost
                    webView.loadUrl(url)
                }
            }.start()
        }
    }

    /** 从远程配置地址读取当前服务器域名；返回形如 https://域名/ ，失败返回 null */
    private fun fetchConfigUrl(): String? {
        val cfg = BuildConfig.CONFIG_URL
        if (cfg.isBlank()) return null
        var conn: HttpURLConnection? = null
        return try {
            conn = (URL(cfg).openConnection() as HttpURLConnection).apply {
                connectTimeout = 2500
                readTimeout = 2500
                requestMethod = "GET"
                setRequestProperty("Cache-Control", "no-cache")
            }
            if (conn.responseCode != 200) return null
            val body = conn.inputStream.bufferedReader().use { it.readText() }
            val m = Regex("\"url\"\\s*:\\s*\"([^\"]+)\"").find(body)
            var u = m?.groupValues?.get(1)?.trim() ?: return null
            if (!u.startsWith("https://") && !u.startsWith("http://")) return null
            if (!u.endsWith("/")) u += "/"
            u
        } catch (e: Exception) {
            null
        } finally {
            conn?.disconnect()
        }
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        webView.saveState(outState)
    }

    override fun onResume() {
        super.onResume()
        webView.onResume()
    }

    override fun onPause() {
        webView.onPause()
        CookieManager.getInstance().flush()
        super.onPause()
    }

    override fun onDestroy() {
        webView.destroy()
        super.onDestroy()
    }

    private fun isOwnSite(uri: Uri): Boolean =
        (uri.scheme == "http" || uri.scheme == "https") && uri.host.equals(siteHost, ignoreCase = true)

    /** 打开外部链接：Telegram 优先用 App 打开，没装则用浏览器 */
    fun openExternal(url: String) {
        var target = Uri.parse(url)
        val host = target.host?.lowercase()
        if ((host == "t.me" || host == "telegram.me") && target.pathSegments.isNotEmpty()) {
            val tg = Intent(Intent.ACTION_VIEW, Uri.parse("tg://resolve?domain=" + target.pathSegments[0]))
            try {
                startActivity(tg)
                return
            } catch (_: ActivityNotFoundException) { /* 没装 Telegram，继续用浏览器 */ }
        }
        if (target.scheme == "tg") {
            try { startActivity(Intent(Intent.ACTION_VIEW, target)); return } catch (_: ActivityNotFoundException) {
                target = Uri.parse("https://t.me/" + (target.getQueryParameter("domain") ?: ""))
            }
        }
        try {
            startActivity(Intent(Intent.ACTION_VIEW, target))
        } catch (_: ActivityNotFoundException) {
            Toast.makeText(this, url, Toast.LENGTH_LONG).show()
        }
    }

    fun copyToClipboard(text: String) {
        val cm = getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
        cm.setPrimaryClip(ClipData.newPlainText("code", text))
    }

    private fun buildErrorView(): View = LinearLayout(this).apply {
        orientation = LinearLayout.VERTICAL
        gravity = Gravity.CENTER
        setBackgroundColor(0xFFFFFFFF.toInt())
        visibility = View.GONE
        isClickable = true
        addView(TextView(context).apply {
            setText(R.string.offline)
            setTextColor(0xFF6B7280.toInt())
            textSize = 16f
            gravity = Gravity.CENTER
        })
        addView(Button(context).apply {
            setText(R.string.retry)
            setOnClickListener {
                errorView.visibility = View.GONE
                progress.visibility = View.VISIBLE
                // 重试时重新读取远程配置：域名若已切换，自动连到新域名
                Thread {
                    val resolved = fetchConfigUrl()
                    val prefs = getSharedPreferences("cfg", Context.MODE_PRIVATE)
                    val url = resolved ?: prefs.getString("server_url", null) ?: BuildConfig.SERVER_URL
                    if (resolved != null) prefs.edit().putString("server_url", resolved).apply()
                    runOnUiThread {
                        siteHost = Uri.parse(url).host ?: siteHost
                        webView.loadUrl(url)
                    }
                }.start()
            }
        }, LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply { topMargin = 32 })
    }
}

/** 暴露给网页的接口：window.AndroidBridge.copy(text) / openExternal(url) */
class WebBridge(private val activity: MainActivity) {
    @JavascriptInterface
    fun copy(text: String) {
        activity.runOnUiThread { activity.copyToClipboard(text) }
    }

    @JavascriptInterface
    fun openExternal(url: String) {
        activity.runOnUiThread { activity.openExternal(url) }
    }
}
