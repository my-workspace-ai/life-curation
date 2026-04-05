package com.lifecuration.infra.persistence

import com.navercorp.spring.data.jdbc.plus.repository.JdbcRepository
import org.springframework.stereotype.Repository

@Repository
interface PlaceJdbcRepository : JdbcRepository<PlaceEntity, Long>
