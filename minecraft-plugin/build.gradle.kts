plugins { java }
group = "dev.kingdactyl"
version = "0.1.0"
repositories {
    mavenLocal()
    mavenCentral()
    maven("https://repo.papermc.io/repository/maven-public/")
}
dependencies {
    compileOnly("io.papermc.paper:paper-api:26.3.build.205-stable")
    compileOnly("com.google.code.gson:gson:2.14.0")
}
java { toolchain.languageVersion.set(JavaLanguageVersion.of(25)) }
tasks.withType<JavaCompile>().configureEach { options.encoding = "UTF-8" }
tasks.jar { isPreserveFileTimestamps = false; isReproducibleFileOrder = true }
tasks.jar { from("../LICENSE") { into("META-INF") } }

val transportChecks by sourceSets.creating {
    compileClasspath += sourceSets.main.get().output
    runtimeClasspath += sourceSets.main.get().output
}
val checkBridgeTransport by tasks.registering(JavaExec::class) {
    dependsOn(tasks.named(transportChecks.classesTaskName))
    classpath = transportChecks.runtimeClasspath
    mainClass.set("dev.kingdactyl.BridgeTransportChecks")
}
tasks.check { dependsOn(checkBridgeTransport) }
