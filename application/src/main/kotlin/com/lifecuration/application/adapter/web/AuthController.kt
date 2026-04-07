package com.lifecuration.application.adapter.web

import com.lifecuration.application.auth.JwtService
import com.lifecuration.application.auth.KakaoOAuthService
import org.springframework.http.ResponseEntity
import org.springframework.web.bind.annotation.GetMapping
import org.springframework.web.bind.annotation.RequestMapping
import org.springframework.web.bind.annotation.RequestParam
import org.springframework.web.bind.annotation.RestController

@RestController
@RequestMapping("/api/auth")
class AuthController(
    private val kakaoOAuthService: KakaoOAuthService,
    private val jwtService: JwtService,
) {
    @GetMapping("/kakao")
    fun kakaoLogin(): ResponseEntity<Map<String, String>> {
        val url = kakaoOAuthService.getAuthUrl()
        return ResponseEntity.ok(mapOf("url" to url))
    }

    @GetMapping("/kakao/callback")
    fun kakaoCallback(@RequestParam code: String): ResponseEntity<Map<String, String>> {
        val user = kakaoOAuthService.handleCallback(code)
        val token = jwtService.generate(user.id!!)
        return ResponseEntity.ok(mapOf("token" to token))
    }
}
