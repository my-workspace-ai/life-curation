package com.lifecuration.api.admin

import com.lifecuration.application.model.UserPlan
import com.lifecuration.application.port.PlaceRepositoryPort
import com.lifecuration.application.port.UserPlanRepositoryPort
import com.lifecuration.application.port.UserRepositoryPort
import io.github.oshai.kotlinlogging.KotlinLogging
import org.springframework.jdbc.core.JdbcTemplate
import org.springframework.stereotype.Service
import java.time.LocalDateTime

private val logger = KotlinLogging.logger {}

@Service
class AdminService(
    private val userRepositoryPort: UserRepositoryPort,
    private val userPlanRepositoryPort: UserPlanRepositoryPort,
    private val placeRepositoryPort: PlaceRepositoryPort,
    private val jdbcTemplate: JdbcTemplate,
) {
    fun getUsers(page: Int, size: Int, plan: String?, q: String?): AdminUsersResponse {
        val offset = page * size
        val conditions = mutableListOf<String>()
        val args = mutableListOf<Any>()

        if (!plan.isNullOrBlank()) {
            conditions.add("up.plan = ?")
            args.add(plan)
        }
        if (!q.isNullOrBlank()) {
            conditions.add("(u.nickname LIKE ? OR u.email LIKE ?)")
            args.add("%$q%")
            args.add("%$q%")
        }

        val where = if (conditions.isEmpty()) "" else "WHERE ${conditions.joinToString(" AND ")}"
        val countSql = "SELECT COUNT(*) FROM users u LEFT JOIN user_plan up ON u.id = up.user_id $where"
        val total = jdbcTemplate.queryForObject(countSql, Int::class.java, *args.toTypedArray()) ?: 0

        args.add(size)
        args.add(offset)
        val sql = """
            SELECT u.id, u.nickname, u.email, u.created_at,
                   COALESCE(up.plan, 'free') AS plan,
                   (SELECT COUNT(*) FROM place p WHERE p.user_id = u.id) AS saved_count
            FROM users u
            LEFT JOIN user_plan up ON u.id = up.user_id
            $where
            ORDER BY u.created_at DESC
            LIMIT ? OFFSET ?
        """.trimIndent()

        val users = jdbcTemplate.query(sql, { rs, _ ->
            AdminUserDto(
                id = rs.getLong("id"),
                nickname = rs.getString("nickname"),
                email = rs.getString("email"),
                plan = rs.getString("plan"),
                savedCount = rs.getInt("saved_count"),
                createdAt = rs.getTimestamp("created_at")?.toLocalDateTime(),
            )
        }, *args.toTypedArray())

        return AdminUsersResponse(users = users, total = total, page = page, size = size)
    }

    fun updateUserPlan(userId: Long, plan: String, expiresAt: LocalDateTime?) {
        val existing = userPlanRepositoryPort.findByUserId(userId)
            ?: throw NoSuchElementException("유저를 찾을 수 없습니다. userId=$userId")

        val beforePlan = existing.plan
        userPlanRepositoryPort.update(
            existing.copy(
                plan = plan,
                startedAt = if (plan == "premium") LocalDateTime.now() else null,
                expiresAt = expiresAt,
            )
        )

        jdbcTemplate.update(
            "INSERT INTO admin_audit_log (target_id, action, before_value, after_value) VALUES (?, ?, ?, ?)",
            userId, "PLAN_CHANGE", beforePlan, plan,
        )
        logger.info { "플랜 변경: userId=$userId, $beforePlan → $plan" }
    }
}

data class AdminUserDto(
    val id: Long,
    val nickname: String?,
    val email: String?,
    val plan: String,
    val savedCount: Int,
    val createdAt: LocalDateTime?,
)

data class AdminUsersResponse(
    val users: List<AdminUserDto>,
    val total: Int,
    val page: Int,
    val size: Int,
)
