package com.lifecuration.application.admin

import jakarta.servlet.http.HttpServletRequest
import jakarta.servlet.http.HttpServletResponse
import org.springframework.http.HttpStatus
import org.springframework.web.servlet.HandlerInterceptor

class LocalhostOnlyInterceptor : HandlerInterceptor {

    private val allowedAddresses = setOf("127.0.0.1", "0:0:0:0:0:0:0:1", "::1")

    override fun preHandle(
        request: HttpServletRequest,
        response: HttpServletResponse,
        handler: Any,
    ): Boolean {
        val remoteAddr = request.remoteAddr
        if (remoteAddr !in allowedAddresses) {
            response.sendError(HttpStatus.FORBIDDEN.value(), "Admin API는 로컬호스트에서만 접근 가능합니다.")
            return false
        }
        return true
    }
}
