package com.lifecuration.infra.persistence

import org.springframework.data.annotation.Id
import org.springframework.data.relational.core.mapping.Column
import org.springframework.data.relational.core.mapping.Table
import java.time.LocalDateTime

@Table("users")
data class UserEntity(
    @Id @Column("id") val id: Long? = null,
    @Column("kakao_id") val kakaoId: String,
    @Column("email") val email: String?,
    @Column("nickname") val nickname: String?,
    @Column("profile_image") val profileImage: String?,
    @Column("created_at") val createdAt: LocalDateTime? = null,
)
