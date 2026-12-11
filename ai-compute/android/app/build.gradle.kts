plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

// 读取配置：优先环境变量，其次 gradle 参数（-Pxxx=）或 gradle.properties
fun cfg(name: String): String? =
    (System.getenv(name) ?: project.findProperty(name) as String?)?.trim()?.takeIf { it.isNotEmpty() }

// ★ 服务器网址：内置的默认/兜底地址（远程配置读取失败时才用）
val serverUrl: String = (cfg("SERVER_URL") ?: "https://your-domain.com/").let { if (it.endsWith("/")) it else "$it/" }

// ★ 远程配置地址：APP 启动时去这里读"当前该用哪个域名"。
//    填了它，以后换域名只改远程配置文件、不用重新打包。留空则一直用上面的 SERVER_URL。
val configUrl: String = cfg("CONFIG_URL") ?: ""

android {
    namespace = "com.aicompute.app"
    compileSdk = 35

    defaultConfig {
        applicationId = "com.aicompute.app"
        minSdk = 26
        targetSdk = 35
        versionCode = (cfg("VERSION_CODE") ?: "1").toInt()
        versionName = cfg("VERSION_NAME") ?: "1.0.0"
        buildConfigField("String", "SERVER_URL", "\"$serverUrl\"")
        buildConfigField("String", "CONFIG_URL", "\"$configUrl\"")
    }

    buildFeatures { buildConfig = true }

    // 正式签名：KEYSTORE_FILE（相对 app 目录或绝对路径）、KEYSTORE_PASSWORD、KEY_ALIAS、KEY_PASSWORD
    // 以后每个新版本都必须用同一个签名文件，否则用户无法覆盖升级
    signingConfigs {
        create("release") {
            val ks = cfg("KEYSTORE_FILE")
            if (ks != null && file(ks).exists()) {
                storeFile = file(ks)
                storePassword = cfg("KEYSTORE_PASSWORD")
                keyAlias = cfg("KEY_ALIAS")
                keyPassword = cfg("KEY_PASSWORD") ?: cfg("KEYSTORE_PASSWORD")
            }
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = true
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "proguard-rules.pro")
            val rel = signingConfigs.getByName("release")
            signingConfig = if (rel.storeFile != null) rel else {
                logger.warn("⚠ 未配置正式签名，release 包将使用调试签名（仅供测试）")
                signingConfigs.getByName("debug")
            }
        }
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions { jvmTarget = "17" }
}

dependencies {
    implementation("androidx.core:core-ktx:1.13.1")
    implementation("androidx.activity:activity-ktx:1.9.3")
}
