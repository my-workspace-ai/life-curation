package com.lifecuration.api

import org.springframework.boot.autoconfigure.SpringBootApplication
import org.springframework.boot.runApplication

@SpringBootApplication(scanBasePackages = ["com.lifecuration"])
class LifeCurationApplication

fun main(args: Array<String>) {
    runApplication<LifeCurationApplication>(*args)
}
