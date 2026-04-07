package com.lifecuration.business.model

enum class Plan {
    FREE,
    PREMIUM,
    ADMIN;

    val isUnlimited: Boolean get() = this == PREMIUM || this == ADMIN

    companion object {
        fun from(value: String): Plan = entries.first { it.name.equals(value, ignoreCase = true) }
    }
}
