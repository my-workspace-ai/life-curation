pluginManagement {
    repositories {
        mavenCentral()
        gradlePluginPortal()
    }
}

rootProject.name = "lifecuration"

include("business", "application", "application-admin", "infra")
