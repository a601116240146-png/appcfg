# 保留给网页调用的 JS 接口
-keepclassmembers class com.aicompute.app.WebBridge {
    @android.webkit.JavascriptInterface <methods>;
}
