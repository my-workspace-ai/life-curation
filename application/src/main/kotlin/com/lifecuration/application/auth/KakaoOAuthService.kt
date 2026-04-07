package com.lifecuration.application.auth

import com.fasterxml.jackson.annotation.JsonProperty
import com.github.f4b6a3.uuid.UuidCreator
import com.lifecuration.business.model.User
import com.lifecuration.business.model.UserPlan
import com.lifecuration.business.port.UserPlanRepositoryPort
import com.lifecuration.business.port.UserRepositoryPort
import io.github.oshai.kotlinlogging.KotlinLogging
import org.springframework.beans.factory.annotation.Value
import org.springframework.http.HttpEntity
import org.springframework.http.HttpHeaders
import org.springframework.http.HttpMethod
import org.springframework.http.MediaType
import org.springframework.stereotype.Service
import org.springframework.util.LinkedMultiValueMap
import org.springframework.web.client.RestTemplate

private val logger = KotlinLogging.logger {}

@Service
class KakaoOAuthService(
    private val userRepositoryPort: UserRepositoryPort,
    private val userPlanRepositoryPort: UserPlanRepositoryPort,
    private val restTemplate: RestTemplate,
    @Value("\${app.kakao.client-id}") private val clientId: String,
    @Value("\${app.kakao.client-secret}") private val clientSecret: String,
    @Value("\${app.kakao.redirect-uri}") private val redirectUri: String,
) {
    fun getAuthUrl(): String =
        "https://kauth.kakao.com/oauth/authorize" +
            "?client_id=$clientId&redirect_uri=$redirectUri&response_type=code"

    fun handleCallback(code: String): User {
        val accessToken = fetchAccessToken(code)
        val kakaoUser = fetchKakaoUser(accessToken)
        return upsertUser(kakaoUser)
    }

    private fun fetchAccessToken(code: String): String {
        val headers = HttpHeaders().apply { contentType = MediaType.APPLICATION_FORM_URLENCODED }
        val body = LinkedMultiValueMap<String, String>().apply {
            add("grant_type", "authorization_code")
            add("client_id", clientId)
            add("client_secret", clientSecret)
            add("redirect_uri", redirectUri)
            add("code", code)
        }
        val response = restTemplate.postForObject(
            "https://kauth.kakao.com/oauth/token",
            HttpEntity(body, headers),
            KakaoTokenResponse::class.java,
        )
        return response?.accessToken ?: throw RuntimeException("카카오 토큰 발급 실패")
    }

    private fun fetchKakaoUser(accessToken: String): KakaoUserResponse {
        val headers = HttpHeaders().apply { setBearerAuth(accessToken) }
        val response = restTemplate.exchange(
            "https://kapi.kakao.com/v2/user/me",
            HttpMethod.GET,
            HttpEntity<Unit>(headers),
            KakaoUserResponse::class.java,
        )
        return response.body ?: throw RuntimeException("카카오 유저 정보 조회 실패")
    }

    private fun upsertUser(kakaoUser: KakaoUserResponse): User {
        val kakaoId = kakaoUser.id.toString()
        return userRepositoryPort.findByKakaoId(kakaoId) ?: run {
            logger.info { "신규 유저 가입: kakaoId=$kakaoId" }
            val userId = UuidCreator.getTimeOrderedEpochPlus1()
            val newUser = userRepositoryPort.save(
                User(
                    id = userId,
                    kakaoId = kakaoId,
                    email = kakaoUser.kakaoAccount?.email,
                    nickname = kakaoUser.kakaoAccount?.profile?.nickname,
                    profileImage = kakaoUser.kakaoAccount?.profile?.profileImageUrl,
                )
            )
            userPlanRepositoryPort.save(UserPlan(id = UuidCreator.getTimeOrderedEpochPlus1(), userId = newUser.id!!, plan = "free"))
            logger.info { "신규 유저 user_plan 생성: userId=${newUser.id}, plan=free" }
            newUser
        }
    }

    private data class KakaoTokenResponse(
        @JsonProperty("access_token") val accessToken: String?,
    )

    private data class KakaoUserResponse(
        val id: Long,
        @JsonProperty("kakao_account") val kakaoAccount: KakaoAccount?,
    )

    private data class KakaoAccount(
        val email: String?,
        val profile: KakaoProfile?,
    )

    private data class KakaoProfile(
        val nickname: String?,
        @JsonProperty("profile_image_url") val profileImageUrl: String?,
    )
}
